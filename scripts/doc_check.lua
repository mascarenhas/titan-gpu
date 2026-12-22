-- Executable documentation verification for titan-gpu:
--
-- 1. 100% public declaration coverage & exact AST signature parity across
--    `gpu`, `gpu.math`, `gpu.mesh`, `gpu.batch`, and `gpu.cui` against
--    `doc/reference/gpu*.md` (0 missing declarations, 0 stale headings,
--    0 signature mismatches on either native or browser target).
-- 2. Strict `titanc --lint --lint-enable=all --lint-deny=warnings --lint-deny=hints`
--    on every fenced `titan` example block across `README.md`,
--    `skills/titan-gpu/SKILL.md`, and `doc/**/*.md`, as an outside consumer
--    against the compiled native and browser providers.
-- 3. Relative Markdown link and heading-anchor verification across those files.
--
-- Usage:
--   lua scripts/doc_check.lua [--native DIR] [--browser DIR] [--cui DIR]
--                             [--cui-browser DIR] [--titanc PATH] [--keep] [FILE...]
--
-- Fenced Titan block info strings:
--   ```titan signature [target=shared|native|browser] [module=M]
--   ```titan module [target=shared|native|browser] [name=ID]
--   ```titan fragment [target=shared|native|browser] [name=ID]
--   ```titan browser [name=ID]
--   ```titan nocheck reason="..."

local function script_root()
   local dir = (arg and arg[0] or ""):match("^(.*)[/\\]scripts[/\\][^/\\]*$")
   return dir ~= nil and dir ~= "" and dir or "."
end
local ROOT = script_root()
local ENV_REEXEC = "TITAN_GPU_DOC_CHECK_LUA"
local WORK_MARKER = ".doc-check-owner"
local LINT_FLAGS = "--lint --lint-enable=all --lint-deny=warnings --lint-deny=hints"

local work_dir, work_nonce, keep_work

local function q(s)
   return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

local function run(cmd)
   local p = assert(io.popen(cmd .. " 2>&1", "r"))
   local out = p:read("a")
   local ok = p:close()
   return out, ok == true
end

local function remove_work()
   if not work_dir or keep_work then return end
   local f = io.open(work_dir .. "/" .. WORK_MARKER, "rb")
   local owner = f and f:read("a")
   if f then f:close() end
   if owner == work_nonce then os.execute("rm -rf " .. q(work_dir)) end
   work_dir = nil
end

local function die(msg)
   remove_work()
   io.stderr:write("doc_check: ", msg, "\n")
   os.exit(2)
end

local function capture(cmd)
   local out, ok = run(cmd)
   if not ok then die("command failed: " .. cmd .. "\n" .. out) end
   return out
end

local function file_exists(path)
   local f = io.open(path, "rb")
   if not f then return false end
   f:close()
   return true
end

local function read_file(path)
   local f = assert(io.open(path, "rb"))
   local s = f:read("a")
   f:close()
   return s
end

local function write_file(path, text)
   local f = assert(io.open(path, "wb"))
   f:write(text)
   f:close()
end

local function lines_of(text)
   local out = {}
   for line in (text .. "\n"):gmatch("(.-)\r?\n") do out[#out + 1] = line end
   if out[#out] == "" then out[#out] = nil end
   return out
end

local function absolute_path(path)
   if path:sub(1, 1) == "/" then return path end
   local pwd = capture("pwd"):gsub("%s+$", "")
   return pwd .. "/" .. path
end

local function host_platform()
   if package.config:sub(1, 1) == "\\" then return "windows" end
   local u = capture("uname -s"):gsub("%s+$", "")
   if u == "Darwin" then return "macos" end
   return u:lower()
end

----------------------------------------------------------------------------- SDK selection & re-exec

local function select_sdk(titanc)
   local path, ok = run("p=" .. q(titanc) .. "; case $p in */*) ;; *) p=$(command -v \"$p\") || exit 1 ;; esac; " ..
      "case $p in /*) ;; *) p=$(pwd)/$p ;; esac; test -f \"$p\" && test -x \"$p\" && printf '%s' \"$p\"")
   if not ok or path == "" then die("cannot find titanc (" .. titanc .. ")") end
   local root
   root, ok = run(q(path) .. " --print-root")
   root = root:gsub("%s+$", "")
   if not ok or root == "" then die(path .. " --print-root failed") end
   for _, name in ipairs({ "lua", "lua.exe" }) do
      local lua = root .. "/bin/" .. name
      if file_exists(lua) then
         return { titanc = path, root = root, lua = lua }
      end
   end
   die("SDK " .. root .. " has no bin/lua")
end

local function reexec_if_needed(sdk, argv)
   if os.getenv(ENV_REEXEC) == sdk.lua then return end
   local words = { "env", q(ENV_REEXEC .. "=" .. sdk.lua), q(sdk.lua), q(absolute_path(arg[0])) }
   for _, a in ipairs(argv) do words[#words + 1] = q(a) end
   words[#words + 1] = "--titanc"
   words[#words + 1] = q(sdk.titanc)
   local _, how, code = os.execute(table.concat(words, " "))
   os.exit(how == "exit" and code or 128 + (code or 0))
end

local function hash_hex(s)
   local h1, h2 = 0x811c9dc5, 0x01000193
   for i = 1, #s do
      local b = s:byte(i)
      h1 = ((h1 ~ b) * 0x01000193) & 0xffffffff
      h2 = ((h2 ~ (b + (i & 0xff))) * 0x85ebca6b) & 0xffffffff
   end
   return ("%08x%08x"):format(h1, h2)
end

local function decode_json(text)
   local pos, n = 1, #text
   local escapes = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }
   local function skip_ws()
      local _, last = text:find("^[ \t\r\n]*", pos)
      pos = last + 1
   end
   local parse_val
   local function parse_str()
      pos = pos + 1
      local parts = {}
      while pos <= n do
         local c = text:sub(pos, pos)
         if c == '"' then pos = pos + 1; return table.concat(parts) end
         if c == "\\" then
            local e = text:sub(pos + 1, pos + 1)
            if escapes[e] then
               parts[#parts + 1] = escapes[e]
               pos = pos + 2
            elseif e == "u" then
               local hex = text:sub(pos + 2, pos + 5)
               local code = tonumber(hex, 16) or error("bad \\u escape")
               pos = pos + 6
               if code >= 0xD800 and code <= 0xDBFF then
                  local low = text:match("^\\u(%x%x%x%x)", pos) or error("unpaired surrogate")
                  local lo = tonumber(low, 16)
                  code = 0x10000 + (code - 0xD800) * 0x400 + (lo - 0xDC00)
                  pos = pos + 6
               end
               parts[#parts + 1] = utf8.char(code)
            else
               error("bad JSON escape")
            end
         else
            parts[#parts + 1] = c
            pos = pos + 1
         end
      end
      error("unterminated JSON string")
   end
   parse_val = function()
      skip_ws()
      local c = text:sub(pos, pos)
      if c == '"' then return parse_str()
      elseif c == "{" then
         pos = pos + 1
         local obj = {}
         skip_ws()
         if text:sub(pos, pos) == "}" then pos = pos + 1; return obj end
         while true do
            skip_ws()
            local k = parse_str()
            skip_ws()
            if text:sub(pos, pos) ~= ":" then error("expected ':'") end
            pos = pos + 1
            obj[k] = parse_val()
            skip_ws()
            local sep = text:sub(pos, pos)
            pos = pos + 1
            if sep == "}" then return obj end
            if sep ~= "," then error("expected ',' or '}'") end
         end
      elseif c == "[" then
         pos = pos + 1
         local arr = {}
         skip_ws()
         if text:sub(pos, pos) == "]" then pos = pos + 1; return arr end
         while true do
            arr[#arr + 1] = parse_val()
            skip_ws()
            local sep = text:sub(pos, pos)
            pos = pos + 1
            if sep == "]" then return arr end
            if sep ~= "," then error("expected ',' or ']'") end
         end
      elseif text:sub(pos, pos + 3) == "true" then pos = pos + 4; return true
      elseif text:sub(pos, pos + 4) == "false" then pos = pos + 5; return false
      elseif text:sub(pos, pos + 3) == "null" then pos = pos + 4; return nil
      else
         local num = text:match("^%-?%d+%.?%d*[eE]?[%+%-]?%d*", pos)
         if not num or num == "" then error("invalid JSON at " .. pos) end
         pos = pos + #num
         return tonumber(num)
      end
   end
   local v = parse_val()
   skip_ws()
   if pos <= n then error("trailing JSON bytes at " .. pos) end
   return v
end

local function load_parser(sdk)
   local windows = package.config:sub(1, 1) == "\\"
   local ext = windows and ".dll" or ".so"
   local dir = ROOT .. "/scripts"
   local helper_src = dir .. "/parse_ast.titan"
   if not file_exists(helper_src) then die("missing parser helper: " .. helper_src) end
   local src_bytes = read_file(helper_src)
   local tpk_path = sdk.root .. "/lib/titan/0.7/target.tpk"
   if not file_exists(tpk_path) then die("missing target pack: " .. tpk_path) end
   local tpk_bytes = read_file(tpk_path)
   local cache_root = absolute_path(ROOT) .. (windows and "\\build\\.parse-ast-cache" or "/build/.parse-ast-cache")
   local cache = cache_root .. (windows and "\\" or "/") .. hash_hex(sdk.root .. "\0" .. src_bytes .. "\0" .. tpk_bytes)
   local lib = cache .. (windows and "\\parse_ast" or "/parse_ast") .. ext
   if not file_exists(lib) then
      math.randomseed(os.time() + math.floor(os.clock() * 1000000))
      local stage = ("%s.%06x%06x"):format(cache, math.random(0, 0xffffff), math.random(0, 0xffffff))
      local cmd
      if windows then
         cmd = 'mkdir "' .. stage .. '" && "' .. sdk.titanc .. '" -o "' .. stage .. '" --tree "' .. dir .. '" parse_ast'
      else
         cmd = "mkdir -p " .. q(cache_root) .. " && mkdir -p " .. q(stage) .. " && env -u TITAN_PATH -u TITAN_ROOT -u TITAN_TARGET " ..
            q("TITAN_PATH_0_7=" .. sdk.root .. "/lib/titan/0.7") .. " " ..
            q(sdk.titanc) .. " -o " .. q(stage) .. " --tree " .. q(dir) .. " parse_ast"
      end
      local out, ok = run(cmd)
      if not ok then
         if not windows then os.execute("rm -rf " .. q(stage)) end
         die("failed to compile " .. helper_src .. ":\n" .. out)
      end
      if not os.rename(stage, cache) then
         if not windows then os.execute("rm -rf " .. q(stage)) end
         if not file_exists(lib) then die("failed to publish parser helper at " .. cache) end
      end
   end
   package.cpath = cache .. "/?" .. ext .. ";" .. sdk.root .. "/lib/lua/5.5/?" .. ext .. ";" .. package.cpath
   require("titan")
   require("titan-compiler.parser")
   local mod = require("parse_ast")
   return {
      parse = function(name, text)
         local res = decode_json(mod.parse_json(name, text))
         if not res.ok then return nil, res.error end
         return res.nodes, nil
      end,
      error_to_string = function(err) return tostring(err) end,
   }
end

----------------------------------------------------------------------------- problems & scratch dir

local problems = {}
local function problem(file, line, msg)
   problems[#problems + 1] = { file = file, line = line or 0, msg = msg }
end

local function report_problems()
   if #problems == 0 then return 0 end
   for _, p in ipairs(problems) do
      if p.line and p.line > 0 then
         io.stderr:write(p.file, ":", p.line, ": ", p.msg, "\n")
      else
         io.stderr:write(p.file, ": ", p.msg, "\n")
      end
   end
   io.stderr:write("doc_check: ", #problems, " problem(s) found\n")
   return 1
end

local function make_work(parent)
   capture("mkdir -p " .. q(parent))
   math.randomseed(os.time() + math.floor(os.clock() * 1000000))
   for _ = 1, 64 do
      local name = ("%s/doc-check.%06x%06x"):format(parent, math.random(0, 0xffffff), math.random(0, 0xffffff))
      if select(2, run("mkdir " .. q(name))) then
         work_dir = name
         work_nonce = ("%s %d %.6f %x"):format(name, os.time(), os.clock(), math.random(0, 0x7fffffff))
         write_file(name .. "/" .. WORK_MARKER, work_nonce)
         return name
      end
   end
   die("cannot create scratch directory in " .. parent)
end

----------------------------------------------------------------------------- AST extraction

local TARGETS = { "native", "browser" }
local TARGET_SETS = { shared = { "native", "browser" }, native = { "native" }, browser = { "browser" } }

local function type_text(t, ctx)
   local tag = t._tag
   if tag == "Ast.TypeNil" then return "nil"
   elseif tag == "Ast.TypeBoolean" then return "boolean"
   elseif tag == "Ast.TypeInteger" then return "integer"
   elseif tag == "Ast.TypeFloat" then return "float"
   elseif tag == "Ast.TypeString" then return "string"
   elseif tag == "Ast.TypeValue" then return "value"
   elseif tag == "Ast.TypeOption" then return type_text(t.basetype, ctx) .. "?"
   elseif tag == "Ast.TypeArray" then
      local prefix = t.isconst and (t.const_optional and "const? " or "const ") or ""
      return prefix .. "{" .. type_text(t.subtype, ctx) .. "}"
   elseif tag == "Ast.TypeMap" then
      return "{" .. type_text(t.keystype, ctx) .. ": " .. type_text(t.valuestype, ctx) .. "}"
   elseif tag == "Ast.TypeFunction" or tag == "Ast.TypeForeignFunction" then
      local args = {}
      for i, a in ipairs(t.argtypes or {}) do args[i] = type_text(a, ctx) end
      if t.varargtype then args[#args + 1] = "..." .. type_text(t.varargtype, ctx) end
      local rets = {}
      for i, r in ipairs(t.rettypes or {}) do rets[i] = type_text(r, ctx) end
      if t.flexrettype then rets[#rets + 1] = type_text(t.flexrettype, ctx) .. "..." end
      return (tag == "Ast.TypeForeignFunction" and "foreign " or "") ..
         "function(" .. table.concat(args, ", ") .. "): (" .. table.concat(rets, ", ") .. ")"
   end
   local args = ""
   if t.typeargs and #t.typeargs > 0 then
      local parts = {}
      for i, a in ipairs(t.typeargs) do parts[i] = type_text(a, ctx) end
      args = "<|" .. table.concat(parts, ", ") .. "|>"
   end
   if tag == "Ast.TypeQualName" then
      local mod = ctx.imports[t.module] or t.module
      mod = mod:gsub("%.titan$", "")
      return mod .. "." .. t.name .. args
   elseif tag == "Ast.TypeName" then
      if ctx.typeparams[t.name] then return t.name .. args end
      return ctx.module .. "." .. t.name .. args
   elseif tag == "Ast.TypeForeignName" then return "foreign " .. t.name
   elseif tag == "Ast.TypeCPointer" then
      return "foreign " .. (t.const and "const " or "") .. "*" .. type_text(t.subtype, ctx):gsub("^foreign ", "")
   elseif tag == "Ast.TypeCArray" then return type_text(t.base, ctx) .. "[]"
   elseif tag == "Ast.TypeOwned" then return "owned " .. type_text(t.subtype, ctx):gsub("^foreign ", "")
   end
   die("unknown AST type node: " .. tostring(tag))
end

local function typeparams_of(node)
   local set, list = {}, {}
   for _, p in ipairs(node.typeparams or {}) do
      set[p.name] = true
      list[#list + 1] = p.name
   end
   return set, list
end

local function params_of(node, ctx)
   local out = {}
   for _, p in ipairs(node.params or {}) do
      out[#out + 1] = { name = p.name, type = p.type and type_text(p.type, ctx) or "..." }
   end
   return out
end

local function returns_of(node, ctx)
   local out = {}
   for _, r in ipairs(node.rettypes or {}) do out[#out + 1] = type_text(r, ctx) end
   if node.flexrettype then out[#out + 1] = type_text(node.flexrettype, ctx) .. "..." end
   return out
end

local function extract_decls_from_ast(ast, mod, default_imports)
   local ctx = { module = mod, imports = {}, typeparams = {} }
   for k, v in pairs(default_imports or {}) do ctx.imports[k] = v end
   for _, node in ipairs(ast) do
      if node._tag == "Ast.TopLevelImport" then
         ctx.imports[node.localname] = node.modname:gsub("%.titan$", "")
      end
   end
   local decls = {}
   for _, node in ipairs(ast) do
      local tag = node._tag
      if not node.islocal and not node._record_constructor and not node._union_constructor then
         ctx.typeparams = typeparams_of(node)
         local _, tps = typeparams_of(node)
         if tag == "Ast.TopLevelFunc" then
            decls[#decls + 1] = {
               name = node.name,
               entry = { kind = "function", typeparams = tps, params = params_of(node, ctx), returns = returns_of(node, ctx) },
            }
         elseif tag == "Ast.TopLevelMethod" or tag == "Ast.TopLevelStatic" then
            local sep = tag == "Ast.TopLevelMethod" and ":" or "."
            decls[#decls + 1] = {
               name = node.class .. sep .. node.name,
               entry = {
                  kind = tag == "Ast.TopLevelMethod" and "method" or "static",
                  typeparams = tps,
                  params = params_of(node, ctx),
                  returns = returns_of(node, ctx),
               },
            }
         elseif tag == "Ast.TopLevelRecord" then
            local fields = {}
            for _, f in ipairs(node.fields or {}) do
               if not f.islocal then
                  fields[#fields + 1] = { name = f.name, type = type_text(f.type, ctx), const = f.isconst and true or false }
               end
            end
            decls[#decls + 1] = {
               name = node.name,
               entry = { kind = "record", typeparams = tps, fields = fields },
            }
         elseif tag == "Ast.TopLevelInterface" then
            local fields, methods = {}, {}
            for _, f in ipairs(node.fields or {}) do
               fields[#fields + 1] = { name = f.name, type = type_text(f.type, ctx) }
            end
            for _, m in ipairs(node.methods or {}) do
               methods[#methods + 1] = { name = m.name, params = params_of(m, ctx), returns = returns_of(m, ctx) }
            end
            decls[#decls + 1] = {
               name = node.name,
               entry = { kind = "interface", typeparams = tps, fields = fields, methods = methods },
            }
         elseif tag == "Ast.TopLevelUnion" then
            local variants = {}
            for _, v in ipairs(node.variants or {}) do
               local parts = {}
               for _, p in ipairs(v.parts or {}) do parts[#parts + 1] = { name = p.name, type = type_text(p.type, ctx) } end
               variants[#variants + 1] = { name = v.name, parts = parts }
            end
            decls[#decls + 1] = {
               name = node.name,
               entry = { kind = "union", typeparams = tps, variants = variants },
            }
         elseif tag == "Ast.TopLevelTypeAlias" then
            decls[#decls + 1] = {
               name = node.name,
               entry = { kind = "alias", type = type_text(node.type, ctx) },
            }
         elseif tag == "Ast.TopLevelVar" then
            decls[#decls + 1] = {
               name = node.decl.name,
               entry = { kind = node.isconst and "const" or "var", type = node.decl.type and type_text(node.decl.type, ctx) or "?" },
            }
         end
      end
   end
   return decls, ctx.imports
end

local function collect_public_api(parser)
   local surface = { native = {}, browser = {} }
   local modules = {}
   local list = capture("cd " .. q(ROOT) .. " && find src/gpu -name '*.titan' -type f | LC_ALL=C sort")
   for rel in list:gmatch("[^\n]+") do
      local dir, file = rel:match("^src/(.-)/([^/]+)$")
      local mod = dir:gsub("/", ".")
      local target = file:match("%.native%.titan$") and "native" or file:match("%.browser%.titan$") and "browser" or "shared"
      modules[mod] = true
      local ast, err = parser.parse(rel, read_file(ROOT .. "/" .. rel))
      if not ast then die("failed to parse " .. rel .. ": " .. parser.error_to_string(err)) end
      local decls = extract_decls_from_ast(ast, mod)
      for _, d in ipairs(decls) do
         local key = mod .. "." .. d.name
         for _, t in ipairs(TARGET_SETS[target]) do
            if surface[t][key] then die("duplicate public declaration " .. key .. " on " .. t) end
            surface[t][key] = d.entry
         end
      end
   end
   return surface, modules
end

----------------------------------------------------------------------------- Markdown scanning

local CLASSES = {
   signature = { target = true, module = true },
   module = { target = true, name = true },
   fragment = { target = true, name = true },
   browser = { name = true },
   nocheck = { reason = true },
}

local function parse_info(info)
   local words, attrs, pos = {}, {}, 1
   while true do
      local s = info:match("^%s*()", pos)
      if s > #info then break end
      local key, value, e
      key, e = info:match('^([%w_%-]+)="()', s)
      if key then
         local close = info:find('"', e, true)
         if not close then return nil, "unterminated quoted value in info string" end
         value, pos = info:sub(e, close - 1), close + 1
      else
         local word
         word, pos = info:match("^(%S+)()", s)
         key, value = word:match("^([%w_%-]+)=(.*)$")
         if not key then words[#words + 1] = word end
      end
      if key then
         if attrs[key] then return nil, "attribute " .. key .. " given twice" end
         attrs[key] = value
      end
   end
   return words, attrs
end

local function fenced_blocks(path, text)
   local lines, out, i = lines_of(text), {}, 1
   while i <= #lines do
      local indent, fence, info = lines[i]:match("^( *)(```+)%s*(.-)%s*$")
      if not fence then indent, fence, info = lines[i]:match("^( *)(~~~+)%s*(.-)%s*$") end
      if fence and #indent < 4 then
         local body, j = {}, i + 1
         local close = "^ *" .. fence:sub(1, 1):rep(#fence):gsub("%p", "%%%0") .. "+%s*$"
         while j <= #lines and not lines[j]:match(close) do
            local line = lines[j]
            body[#body + 1] = line:sub(1, #indent):match("^ *$") and line:sub(#indent + 1) or line:gsub("^ +", "")
            j = j + 1
         end
         out[#out + 1] = {
            file = path,
            line = i,
            body_line = i + 1,
            fence = fence,
            info = info,
            body = body,
            unclosed = j > #lines,
         }
         i = j + 1
      else
         i = i + 1
      end
   end
   return out
end

local function default_files()
   local files = { "README.md", "skills/titan-gpu/SKILL.md" }
   local out = capture("cd " .. q(ROOT) .. " && find doc -name '*.md' -type f | LC_ALL=C sort")
   for rel in out:gmatch("[^\n]+") do files[#files + 1] = rel end
   return files
end

local function page_module(path)
   local name = path:match("^doc/reference/(gpu[%w%-]*)%.md$")
   return name and (name:gsub("%-", "."))
end

----------------------------------------------------------------------------- signature comparison

-- Turns signature-only Titan declarations into parseable Titan source:
-- * bare `const NAME: T` gets `= nil` (valid syntax for parser.parse; type-checker is not run on signatures)
-- * bare `function ...(...)[: ...]` gets `end` (skipping lines inside `interface` or `record`)
local function complete_signature_source(body)
   local out = {}
   local in_block = false
   local i = 1
   while i <= #body do
      local line = body[i]
      local trimmed = line:match("^%s*(.-)%s*$")
      if trimmed:match("^record%s") or trimmed:match("^interface%s") or trimmed:match("^union%s") then
         in_block = true
         out[#out + 1] = line
         i = i + 1
      elseif in_block then
         out[#out + 1] = line
         if trimmed == "end" then in_block = false end
         i = i + 1
      elseif trimmed:match("^const%s+[%a_][%w_]*%s*:") and not trimmed:find("=", 1, true) then
         out[#out + 1] = line .. " = nil"
         i = i + 1
      elseif trimmed:match("^function%s") then
         -- Collect multi-line function header until closing paren and optional return type finish
         local header = { line }
         local depth = 0
         local function count_parens(s)
            for ch in s:gmatch("[()]") do
               if ch == "(" then depth = depth + 1 elseif ch == ")" then depth = depth - 1 end
            end
         end
         count_parens(line)
         while depth > 0 and i < #body do
            i = i + 1
            header[#header + 1] = body[i]
            count_parens(body[i])
         end
         -- Check if next line is an indented continuation of return type (unlikely) or body
         for _, h in ipairs(header) do out[#out + 1] = h end
         out[#out + 1] = "end"
         i = i + 1
      else
         out[#out + 1] = line
         i = i + 1
      end
   end
   return table.concat(out, "\n") .. "\n"
end

local function format_params(list)
   local parts = {}
   for i, p in ipairs(list or {}) do parts[i] = p.name .. ": " .. p.type end
   return "(" .. table.concat(parts, ", ") .. ")"
end

local function format_returns(list)
   return "(" .. table.concat(list or {}, ", ") .. ")"
end

local function compare_entry(file, line, key, target, doc_e, api_e)
   if not api_e then
      problem(file, line, ("signature `%s` is not a public declaration on %s"):format(key, target))
      return
   end
   if doc_e.kind ~= api_e.kind then
      problem(file, line, ("signature `%s` on %s: documented as %s, source is %s"):format(key, target, doc_e.kind, api_e.kind))
      return
   end
   if doc_e.kind == "const" or doc_e.kind == "var" or doc_e.kind == "alias" then
      if doc_e.type ~= api_e.type then
         problem(file, line, ("signature `%s` on %s: documented type %s, source is %s"):format(key, target, doc_e.type, api_e.type))
      end
      return
   end
   if doc_e.kind == "function" or doc_e.kind == "method" or doc_e.kind == "static" then
      local dp, ap = format_params(doc_e.params), format_params(api_e.params)
      if dp ~= ap then
         problem(file, line, ("signature `%s` on %s: documented params %s, source is %s"):format(key, target, dp, ap))
      end
      local dr, ar = format_returns(doc_e.returns), format_returns(api_e.returns)
      if dr ~= ar then
         problem(file, line, ("signature `%s` on %s: documented returns %s, source is %s"):format(key, target, dr, ar))
      end
      return
   end
   if doc_e.kind == "record" then
      if #doc_e.fields ~= #api_e.fields then
         problem(file, line, ("signature `%s` on %s: documented %d public fields, source has %d"):format(key, target, #doc_e.fields, #api_e.fields))
         return
      end
      for i, df in ipairs(doc_e.fields) do
         local af = api_e.fields[i]
         if df.name ~= af.name or df.type ~= af.type or df.const ~= af.const then
            problem(file, line, ("signature `%s` field %d on %s: documented %s%s: %s, source is %s%s: %s"):format(
               key, i, target, df.const and "const " or "", df.name, df.type, af.const and "const " or "", af.name, af.type))
         end
      end
      return
   end
   if doc_e.kind == "interface" then
      if #doc_e.fields ~= #api_e.fields or #doc_e.methods ~= #api_e.methods then
         problem(file, line, ("signature `%s` on %s: member count mismatch with source"):format(key, target))
         return
      end
      for i, dm in ipairs(doc_e.methods) do
         local am = api_e.methods[i]
         if dm.name ~= am.name or format_params(dm.params) ~= format_params(am.params) or format_returns(dm.returns) ~= format_returns(am.returns) then
            problem(file, line, ("signature `%s.%s` on %s does not match source"):format(key, dm.name, target))
         end
      end
   end
end

local function check_signatures_and_coverage(parser, surface, modules, sig_blocks, check_coverage)
   local documented = { native = {}, browser = {} }
   local page_imports = {}
   local sig_decl_count = 0

   for _, b in ipairs(sig_blocks) do
      local mod = b.attrs.module or page_module(b.file)
      if not mod then
         problem(b.file, b.line, "signature block outside doc/reference/gpu*.md requires module=M")
      elseif not modules[mod] then
         problem(b.file, b.line, "signature block names unknown module '" .. mod .. "'")
      else
         local src = complete_signature_source(b.body)
         local ast, err = parser.parse(b.file .. ":" .. b.line, src)
         if not ast then
            problem(b.file, b.line, "signature block failed to parse: " .. parser.error_to_string(err))
         else
            local imports = page_imports[b.file] or {}
            local decls, block_imports = extract_decls_from_ast(ast, mod, imports)
            for k, v in pairs(block_imports) do imports[k] = v end
            page_imports[b.file] = imports
            local target_spec = b.attrs.target or "shared"
            for _, d in ipairs(decls) do
               sig_decl_count = sig_decl_count + 1
               local key = mod .. "." .. d.name
               for _, t in ipairs(TARGET_SETS[target_spec]) do
                  compare_entry(b.file, b.line, key, t, d.entry, surface[t][key])
                  documented[t][key] = true
               end
            end
         end
      end
   end

   -- Check 100% public coverage (every public declaration across native & browser) and no stale headings
   local all_keys, missing, covered = {}, 0, 0
   for _, t in ipairs(TARGETS) do
      for key in pairs(surface[t]) do all_keys[key] = true end
   end
   local sorted = {}
   for key in pairs(all_keys) do sorted[#sorted + 1] = key end
   table.sort(sorted)
   if check_coverage then
      for _, key in ipairs(sorted) do
         local ok_all = true
         for _, t in ipairs(TARGETS) do
            if surface[t][key] and not documented[t][key] then
               ok_all = false
               missing = missing + 1
               problem("coverage", 0, ("missing signature for public declaration `%s` (%s)"):format(key, t))
            end
         end
         if ok_all then covered = covered + 1 end
      end

      -- Verify every `### \`Name\`` heading on doc/reference/gpu*.md is a real public declaration
      local mod_list = {}
      for m in pairs(modules) do mod_list[#mod_list + 1] = m end
      table.sort(mod_list)
      for _, m in ipairs(mod_list) do
         local rel = "doc/reference/" .. m:gsub("%.", "-") .. ".md"
         if not file_exists(ROOT .. "/" .. rel) then
            problem(rel, 0, "missing reference page for module " .. m)
         else
            local lines = lines_of(read_file(ROOT .. "/" .. rel))
            for lno, line in ipairs(lines) do
               local name = line:match("^###%s+`([^`]+)`%s*$")
               if name then
                  local key = m .. "." .. name
                  if not surface.native[key] and not surface.browser[key] then
                     problem(rel, lno, ("heading `%s` is not a public declaration of %s"):format(name, m))
                  end
               end
            end
         end
      end
   end
   return covered, #sorted, sig_decl_count, missing
end

----------------------------------------------------------------------------- fragment & module lint

local FRAGMENT_ALIASES = {
   gpu = "gpu",
   gmath = "gpu.math",
   mesh = "gpu.mesh",
   batch = "gpu.batch",
   gcui = "gpu.cui",
   cui = "cui",
   app = "cui.app",
   controls = "cui.controls",
   layout = "cui.layout",
   draw = "cui.draw",
   hud = "cui.hud",
   web = "cui.web",
   io = "io",
   math = "math",
   strings = "string",
   browser = "browser",
}

local function strip_comments_and_strings(text)
   local out, i, n = {}, 1, #text
   while i <= n do
      local c = text:sub(i, i)
      if text:sub(i, i + 1) == "--" then
         local eq = text:match("^%-%-%[(=*)%[", i)
         if eq then
            local close = "]" .. eq .. "]"
            local e = text:find(close, i + 4 + #eq, true)
            i = e and (e + #close) or (n + 1)
         else
            local nl = text:find("\n", i + 2, true)
            i = nl and (nl + 1) or (n + 1)
         end
         out[#out + 1] = " "
      elseif c == '"' or c == "'" then
         local qch = c
         i = i + 1
         while i <= n do
            local ch = text:sub(i, i)
            if ch == "\\" then i = i + 2
            elseif ch == qch then i = i + 1; break
            else i = i + 1 end
         end
         out[#out + 1] = " "
      elseif c == "[" and text:match("^%[=*%[", i) then
         local eq = text:match("^%[(=*)%[", i)
         local close = "]" .. eq .. "]"
         local e = text:find(close, i + 2 + #eq, true)
         i = e and (e + #close) or (n + 1)
         out[#out + 1] = " "
      else
         out[#out + 1] = c
         i = i + 1
      end
   end
   return table.concat(out)
end

local function fragment_imports(body_text)
   local clean = strip_comments_and_strings(body_text)
   local shadowed = {}
   for name in clean:gmatch("%f[%w_]local%s+([%a_][%w_]*)") do shadowed[name] = true end
   for name in clean:gmatch("%f[%w_]const%s+([%a_][%w_]*)") do shadowed[name] = true end
   local used = {}
   for ident in clean:gmatch("([%a_][%w_]*)%s*[.:]") do
      if FRAGMENT_ALIASES[ident] and not shadowed[ident] then used[ident] = true end
   end
   local list = {}
   for alias in pairs(used) do list[#list + 1] = alias end
   table.sort(list)
   return list
end

local function build_unit_source(unit)
   local lines, map = {}, {}
   local function add(text, file, line)
      lines[#lines + 1] = text
      if file then map[#lines] = { file = file, line = line } end
   end
   if unit.class == "fragment" then
      local body = {}
      for _, b in ipairs(unit.blocks) do
         for _, l in ipairs(b.body) do body[#body + 1] = l end
      end
      local imports = fragment_imports(table.concat(body, "\n"))
      for _, alias in ipairs(imports) do
         add(('local %s = import "%s"'):format(alias, FRAGMENT_ALIASES[alias]))
      end
      add("")
      add("function fragment()")
      for _, b in ipairs(unit.blocks) do
         for i, l in ipairs(b.body) do add(l, b.file, b.body_line + i - 1) end
      end
      add("end")
      return lines, map
   end
   for _, b in ipairs(unit.blocks) do
      for i, l in ipairs(b.body) do add(l, b.file, b.body_line + i - 1) end
   end
   return lines, map
end

local function relocate(out, dir, maps)
   return (out:gsub(dir:gsub("%p", "%%%0") .. "/(doc_%d+)%.titan:(%d+):?(%d*)", function(mod, line, col)
      local at = maps[mod] and maps[mod][tonumber(line)]
      if not at then return mod .. " (harness) line " .. line end
      return at.file .. ":" .. at.line .. (col ~= "" and (":" .. col) or "")
   end))
end

local function lint_env(target, opts, sdk)
   if target == "native" then
      local paths = { opts.native }
      if opts.cui then paths[#paths + 1] = opts.cui end
      paths[#paths + 1] = sdk.root .. "/lib/titan/0.7"
      return "TITAN_PATH_0_7=" .. q(table.concat(paths, ";")), ""
   end
   local profile_file = sdk.root .. "/lib/titan-browser/0.7/build-profile"
   local profile = file_exists(profile_file) and read_file(profile_file):gsub("%s+", "") or "production"
   local paths = { opts.browser }
   if opts.cui_browser then paths[#paths + 1] = opts.cui_browser end
   paths[#paths + 1] = sdk.root .. "/lib/titan-browser/0.7"
   return "TITAN_PATH_0_7=" .. q(table.concat(paths, ";")) .. " TITAN_BUILD_PROFILE=" .. q(profile), "-T browser"
end

local function lint_target(target, units, opts, sdk, work, skip)
   local failed, todo = {}, {}
   for _, u in ipairs(units) do
      if not skip[u.id] then todo[#todo + 1] = u end
   end
   if #todo == 0 then return failed end
   local dir = work .. "/" .. target
   capture("mkdir -p " .. q(dir))
   local names, maps = {}, {}
   for _, u in ipairs(todo) do
      local lines, map = build_unit_source(u)
      write_file(dir .. "/" .. u.id .. ".titan", table.concat(lines, "\n") .. "\n")
      names[#names + 1] = u.id
      maps[u.id] = map
   end
   local env, flags = lint_env(target, opts, sdk)
   local function lint(mods)
      return run("cd " .. q(dir) .. " && env " .. env .. " " .. q(sdk.titanc) .. " " .. flags .. " " .. LINT_FLAGS ..
         " --tree " .. q(dir) .. " " .. table.concat(mods, " "))
   end
   local _, ok = lint(names)
   if ok then return failed end
   for _, u in ipairs(todo) do
      local out, unit_ok = lint({ u.id })
      if not unit_ok then
         failed[u.id] = true
         problem(u.blocks[1].file, u.blocks[1].line, ("%s %s failed strict lint on %s:\n%s"):format(
            u.class, u.name and ("'" .. u.name .. "'") or "block", target, relocate(out, dir, maps):gsub("%s+$", "")))
      end
   end
   return failed
end

----------------------------------------------------------------------------- relative link check

local function github_slug(heading)
   local s = heading:lower()
   s = s:gsub("`", "")
   s = s:gsub("[^%w_%s%-]", "")
   s = s:gsub("%s+", "-")
   return s
end

local function heading_slugs(text)
   local slugs, counts = {}, {}
   local in_fence = false
   for _, line in ipairs(lines_of(text)) do
      if line:match("^%s*```") or line:match("^%s*~~~") then
         in_fence = not in_fence
      elseif not in_fence then
         local h = line:match("^#+%s+(.-)%s*$")
         if h then
            local base = github_slug(h)
            local n = counts[base] or 0
            counts[base] = n + 1
            slugs[n == 0 and base or (base .. "-" .. n)] = true
         end
      end
   end
   return slugs
end

local function dirname(path)
   return path:match("^(.*)/[^/]+$") or "."
end

local function normalize_rel(base_dir, rel)
   local parts = {}
   local joined = (base_dir == "." and "" or (base_dir .. "/")) .. rel
   for seg in joined:gmatch("[^/]+") do
      if seg == ".." then
         if #parts == 0 then return nil end
         parts[#parts] = nil
      elseif seg ~= "." then
         parts[#parts + 1] = seg
      end
   end
   return table.concat(parts, "/")
end

local function resolve_input(path)
   if path:sub(1, 1) == "/" then return path end
   return ROOT .. "/" .. path
end

local function check_links(files)
   local slug_cache = {}
   local link_count = 0
   for _, rel in ipairs(files) do
      local text = read_file(resolve_input(rel))
      local in_fence = false
      for lno, line in ipairs(lines_of(text)) do
         if line:match("^%s*```") or line:match("^%s*~~~") then
            in_fence = not in_fence
         elseif not in_fence then
            -- Strip inline code spans before scanning links
            local stripped = line:gsub("`[^`]*`", "")
            for target in stripped:gmatch("%[[^%]]*%]%(([^)%s]+)%)") do
               if not target:match("^https?://") and not target:match("^mailto:") then
                  link_count = link_count + 1
                  local path_part, anchor = target:match("^([^#]*)#?(.*)$")
                  local resolved = path_part == "" and rel or normalize_rel(dirname(rel), path_part)
                  local disk_path = resolved and resolve_input(resolved) or nil
                  if not disk_path or not file_exists(disk_path) then
                     problem(rel, lno, "broken relative link: " .. target)
                  elseif anchor ~= "" and resolved:match("%.md$") then
                     if not slug_cache[disk_path] then
                        slug_cache[disk_path] = heading_slugs(read_file(disk_path))
                     end
                     if not slug_cache[disk_path][anchor] then
                        problem(rel, lno, "broken anchor #" .. anchor .. " in " .. resolved)
                     end
                  end
               end
            end
         end
      end
   end
   return link_count
end

----------------------------------------------------------------------------- CLI & main

local function detect_dir(candidates, probe_file)
   for i = 1, #candidates do
      local dir = candidates[i]
      if dir and dir ~= "" and file_exists(dir .. "/" .. probe_file) then return absolute_path(dir) end
   end
   return nil
end

local function parse_args(argv)
   local opts = { titanc = os.getenv("TITANC") or "titanc", files = {} }
   local i = 1
   while i <= #argv do
      local a = argv[i]
      local function val()
         i = i + 1
         return argv[i] or die(a .. " requires a value")
      end
      if a == "--native" then opts.native = absolute_path(val())
      elseif a == "--browser" then opts.browser = absolute_path(val())
      elseif a == "--cui" then opts.cui = absolute_path(val())
      elseif a == "--cui-browser" then opts.cui_browser = absolute_path(val())
      elseif a == "--titanc" then opts.titanc = val()
      elseif a == "--keep" then keep_work = true
      elseif a:sub(1, 1) == "-" then die("unknown option: " .. a)
      else opts.files[#opts.files + 1] = a end
      i = i + 1
   end
   return opts
end

local function main(argv)
   local opts = parse_args(argv)
   local sdk = select_sdk(opts.titanc)
   reexec_if_needed(sdk, argv)
   local parser = load_parser(sdk)

   local plat = host_platform()
   local profile = os.getenv("TITAN_BUILD_PROFILE") or "production"
   local native_ext = plat == "windows" and "gpu.dll" or "gpu.so"
   local cui_ext = plat == "windows" and "cui.dll" or "cui.so"

   if not opts.native then
      opts.native = detect_dir({
         ROOT .. "/build/" .. plat .. "-" .. profile,
         ROOT .. "/build/" .. plat .. "-production",
         ROOT .. "/build/" .. plat .. "-validation",
      }, native_ext)
   end
   if not opts.browser then
      opts.browser = detect_dir({
         ROOT .. "/build/browser-" .. profile,
         ROOT .. "/build/browser-production",
         ROOT .. "/build/browser-validation",
      }, "gpu.a")
   end
   if not opts.cui then
      opts.cui = detect_dir({
         os.getenv("GPU_CUI") or false,
         ROOT .. "/../titan-cui/build/" .. plat .. "-" .. profile,
         ROOT .. "/../titan-cui/build/" .. plat .. "-production",
         ROOT .. "/../titan-cui/build/" .. plat .. "-validation",
      }, cui_ext)
   end
   if not opts.cui_browser then
      opts.cui_browser = detect_dir({
         os.getenv("GPU_CUI_BROWSER") or false,
         ROOT .. "/../titan-cui/build/browser-" .. profile .. "/provider",
         ROOT .. "/../titan-cui/build/browser-production/provider",
         ROOT .. "/../titan-cui/build/browser-validation/provider",
      }, "cui.a")
   end

   if not opts.native then die("no native gpu provider found (pass --native DIR or run `make`)") end
   if not opts.browser then die("no browser gpu provider found (pass --browser DIR or run `make browser`)") end

   local files = #opts.files > 0 and opts.files or default_files()
   local surface, modules = collect_public_api(parser)

   local sig_blocks, units = {}, {}
   local counts = { signature = 0, module = 0, fragment = 0, browser = 0, nocheck = 0 }

   for _, file in ipairs(files) do
      local text = read_file(resolve_input(file))
      local groups, order = {}, {}
      for _, b in ipairs(fenced_blocks(file, text)) do
         local words, attrs = parse_info(b.info)
         if b.unclosed then
            problem(file, b.line, "unclosed fenced code block")
         elseif not words then
            problem(file, b.line, attrs)
         elseif words[1] == "lua" and table.concat(b.body, "\n"):find('import%s+"gpu', 1) then
            problem(file, b.line, "Titan snippet fenced as ```lua instead of ```titan <class>")
         elseif words[1] == "titan" then
            local class = words[2]
            local spec = class and CLASSES[class]
            if not class then
               problem(file, b.line, "unclassified ```titan block (use signature, module, fragment, browser, or nocheck)")
            elseif not spec then
               problem(file, b.line, "unknown ```titan block class '" .. class .. "'")
            elseif words[3] then
               problem(file, b.line, "unexpected token '" .. words[3] .. "' in info string")
            else
               local ok = true
               for k in pairs(attrs) do
                  if not spec[k] then
                     problem(file, b.line, class .. " blocks take no " .. k .. "= attribute")
                     ok = false
                  end
               end
               if attrs.target and not TARGET_SETS[attrs.target] then
                  problem(file, b.line, "target must be shared, native, or browser")
                  ok = false
               end
               if class == "nocheck" and not (attrs.reason and attrs.reason:match("%S")) then
                  problem(file, b.line, 'nocheck blocks require reason="..."')
                  ok = false
               end
               if ok then
                  b.class, b.attrs = class, attrs
                  counts[class] = counts[class] + 1
                  if class == "signature" then
                     sig_blocks[#sig_blocks + 1] = b
                  elseif class ~= "nocheck" then
                     local target = class == "browser" and "browser" or (attrs.target or "shared")
                     local key = attrs.name or ("#" .. b.line)
                     local g = groups[key]
                     if not g then
                        g = {
                           class = class == "browser" and "module" or class,
                           target = target,
                           name = attrs.name,
                           blocks = {},
                        }
                        groups[key] = g
                        order[#order + 1] = key
                     elseif g.class ~= (class == "browser" and "module" or class) or g.target ~= target then
                        problem(file, b.line, "blocks named '" .. attrs.name .. "' differ in class or target")
                     end
                     g.blocks[#g.blocks + 1] = b
                  end
               end
            end
         end
      end
      for _, key in ipairs(order) do units[#units + 1] = groups[key] end
   end

   local covered, total_decls, sig_decls, missing = check_signatures_and_coverage(
      parser, surface, modules, sig_blocks, #opts.files == 0)

   local units_by_target = { native = {}, browser = {} }
   for i, u in ipairs(units) do
      u.id = ("doc_%03d"):format(i)
      for _, t in ipairs(TARGET_SETS[u.target]) do
         units_by_target[t][#units_by_target[t] + 1] = u
      end
   end

   local work = make_work(opts.native)
   local native_failed = lint_target("native", units_by_target.native, opts, sdk, work, {})
   lint_target("browser", units_by_target.browser, opts, sdk, work, native_failed)

   local link_count = check_links(files)

   io.write(("doc_check: titanc %s (SDK %s)\n"):format(sdk.titanc, sdk.root))
   io.write(("doc_check: coverage %d/%d public declarations across 5 modules (%d signature blocks, %d checked declarations, %d missing)\n"):format(
      covered, total_decls, counts.signature, sig_decls, missing))
   io.write(("doc_check: %d file(s), %d relative link(s); %d module, %d fragment, %d browser, %d nocheck block(s); %d native and %d browser strict-lint unit(s)\n"):format(
      #files, link_count, counts.module, counts.fragment, counts.browser, counts.nocheck,
      #units_by_target.native, #units_by_target.browser))
   if keep_work then io.write("doc_check: kept scratch tree ", work, "\n") end
   local status = report_problems()
   if status == 0 then io.write("doc_check: PASS\n") end
   return status
end

local ok, status = xpcall(main, debug.traceback, arg)
remove_work()
if not ok then
   io.stderr:write("doc_check: ", tostring(status), "\n")
   os.exit(2)
end
os.exit(status)
