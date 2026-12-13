-- titan-gpu's build: the `gpu` provider and its test suites, with titanc. No CMake.
--
--   lua scripts/build_gpu.lua <command> [options] [-- test-args...]
--
-- Commands:
--   build        the provider: <out>/gpu.so and gpu.a (--target browser: <out>/gpu.a)
--   lint         strict lint (every rule on, warnings and hints denied) of the provider modules
--                and the test suites, for the host or (--target browser) the browser target
--   tests        build the suites: natively <out>/tests/gpu-tests (the conformance suites on the
--                test-only surfaceless EGL host); --target browser: <out>/tests/gpu-tests.mjs and
--                gpu-grants.mjs (the same suites, plus browser-only ones, on WebGL2)
--   test         tests, then run them: natively on each API of --api; --target browser in
--                headless Chromium (tests/browser/run.mjs), with every manifest and then with
--                less of them (no gpu grant, CUI's grants only, no capture grant)
--                (arguments after -- go to the runner)
--   gen          regenerate web/gpu-webgl.bindings.mjs and web/gpu-capture.bindings.mjs from
--                their .d.ts with titan-dts-gen (the JavaScript only; no Titan wrapper is used)
--   gen-check    gen into a scratch directory and fail when a committed file differs, or when
--                the browser backend invokes a member the .d.ts does not grant (or the .d.ts
--                grants one it never invokes)
--   audit-linux  linux: the provider (gpu.so and gpu.a) needs no GL, EGL or window-system
--                library (NEEDED is libc, libm and libgcc_s only; no gl*/egl* symbol imported)
--   cui-tests    build <out>/cui-tests/gpu-cui-tests (tests-cui: gpu.cui and the issue #1 scene
--                on a real cui.app.App; needs titan-cui, see --cui)
--   cui-test     cui-tests, then run them on each display of --display (linux: x11 under Xvfb
--                and wayland under headless cage; macos: cocoa; windows: win32; forces OpenGL)
--   examples     build examples: native builds viewport-demo, gpu-only and gravity-assist;
--                --target browser builds gravity-assist into <out>/examples/gravity-assist/www
--   consumer     the provider as an outside consumer sees it: examples/gpu-only built against
--                <out> and an isolated titan-only lib dir (no cui anywhere on the path), dynamic
--                and --static, and run
--                (--from DIR, --to DIR; titan-install publishes them)
--   stage-browser copy a built browser gpu.a and the manifests into a rock's dist/browser:
--                <to>/gpu.a, <to>/gpu/webgl.bindings.mjs, <to>/gpu/capture.bindings.mjs
--   print-out    the output directory these options select
--
-- Options:
--   --titanc PATH     compiler driver ($TITANC, else titanc)
--   --root DIR        output root (default build); output is <DIR>/<platform>-<profile>
--   --output DIR      exact output directory (overrides --root)
--   --jobs N          parallel jobs ($TITAN_JOBS, else 4)
--   --target browser  the WebAssembly provider and suites
--   --api LIST        test: core, es or core,es (default core,es): GPU_TEST_API of each run
--   --dts-gen PATH    titan-dts-gen ($TITAN_DTS_GEN, else titan-dts-gen)
--   --node PATH       Node 26+ for the browser runner ($TITAN_NODE, else node)
--   --chrome PATH     headless Chromium ($TITAN_CHROME)
--   --cui-webgl FILE  CUI's generated cui-webgl.bindings.mjs, for the CUI-grants-only gate
--                     ($GPU_CUI_WEBGL_BINDINGS, else ../titan-cui/gen/browser/ next to this tree)
--   --display LIST    cui-test: x11, wayland, cocoa, win32 (default: per host OS)
--   --cui DIR         a titan-cui provider directory (cui.so/cui.a, or the browser cui.a) for
--                     gpu.cui, the examples and tests-cui, put first on TITAN_PATH_0_6; default:
--                     cui as installed in the SDK tree
--   --from DIR        stage, stage-browser: the build output to take
--   --to DIR          stage: the rock's prefix; stage-browser: its dist/browser directory
--   -v                echo every command
--
-- Environment: TITAN_BUILD_PROFILE (production|validation, default production);
-- LIBGL_ALWAYS_SOFTWARE=1 runs the native suites on llvmpipe instead of the machine's driver.

local function script_root()
   local dir = (arg and arg[0] or ""):match("^(.*)[/\\]scripts[/\\][^/\\]*$")
   return dir ~= nil and dir ~= "" and dir or "."
end

local ROOT = script_root()
local WINDOWS = package.config:sub(1, 1) == "\\"
local VERBOSE = false

-- The provider's modules, per target. gpu.cui imports cui (titan-cui): installed in the SDK
-- tree, or a provider directory named with --cui DIR.
local NATIVE_ROOTS = { "gpu", "gpu.math", "gpu.mesh", "gpu.batch", "gpu.cui" }
local BROWSER_ROOTS = { "gpu", "gpu.math", "gpu.mesh", "gpu.batch", "gpu.cui" }
-- Private C of the native backend (not installed; compiled into the provider).
local NATIVE_C = { "src/gpu/gl.c" }
-- The test-only GL hosts (tests/gl_host: surfaceless EGL natively, WebGL2 in the browser) and
-- the suites (tests/*_test.titan).
local TEST_C = { "tests/gl_host/egl_host.c" }
local TEST_SUPPORT = { "gl_host", "gpu_support" }
-- The browser suites: every test module except the manifest gates, and the gates alone (run on
-- pages composing fewer grants).
local BROWSER_GATES = "grants_test"
-- The generated manifests (titan-dts-gen module, declarations, committed JavaScript).
local GEN = {
   { module = "gpu.webgl", input = "web/gpu-webgl.d.ts", output = "web/gpu-webgl.bindings.mjs" },
   { module = "gpu.capture", input = "web/gpu-capture.d.ts", output = "web/gpu-capture.bindings.mjs" },
}
-- The browser backend, whose invoked members must be exactly what GEN grants; the bounded sinks
-- it calls invoke these methods.
local BROWSER_BACKEND = { "src/gpu/backend.browser.titan", "src/gpu/passgl.browser.titan" }
local SINK_METHODS = {
   webgl_buffer_sub_data = "bufferSubData", webgl_buffer_sub_data_f32 = "bufferSubData",
   webgl_buffer_sub_data_ptr = "bufferSubData", webgl_tex_image_2d_ptr = "texImage2D",
   webgl_tex_sub_image_2d = "texSubImage2D", webgl_read_pixels_u8 = "readPixels",
}

local function fail(msg)
   io.stderr:write("build_gpu: ", msg, "\n")
   os.exit(1)
end

local function quote(s)
   s = tostring(s)
   if s:match("^[%w%-%._/:=,+@]+$") then return s end
   if WINDOWS then return '"' .. s:gsub('(\\*)"', '%1%1\\"'):gsub('(\\+)$', '%1%1') .. '"' end
   return "'" .. s:gsub("'", "'\\''") .. "'"
end

local function cmdline(argv, env)
   local parts = {}
   for i = 1, #argv do
      local a = argv[i]
      if i == 1 and WINDOWS then a = tostring(a):gsub("/", "\\") end
      parts[i] = quote(a)
   end
   local line = table.concat(parts, " ")
   if env and #env > 0 then
      local pre = {}
      for i = 1, #env do
         if WINDOWS then
            pre[i] = 'set "' .. tostring(env[i]) .. '" &&'
         else
            pre[i] = quote(env[i])
         end
      end
      if WINDOWS then return table.concat(pre, " ") .. " " .. line end
      line = "env " .. table.concat(pre, " ") .. " " .. line
   end
   return line
end

local function run(argv, env, allow_fail)
   local line = cmdline(argv, env)
   if VERBOSE then io.stderr:write("+ ", line, "\n") end
   local ok, _, code = os.execute(line)
   if not ok and not allow_fail then fail(("command failed (exit %s): %s"):format(tostring(code), line)) end
   return ok, code
end

local function capture(argv)
   local line = cmdline(argv)
   if VERBOSE then io.stderr:write("+ ", line, "\n") end
   local p = io.popen(line, "r") or fail("cannot run: " .. line)
   local out = p:read("a")
   local ok, _, code = p:close()
   if not ok then fail(("command failed (exit %s): %s"):format(tostring(code), line)) end
   return out
end

local function append(dst, src)
   for i = 1, #src do dst[#dst + 1] = src[i] end
   return dst
end

local function host_platform()
   if WINDOWS then return "windows" end
   local uname = capture({ "uname", "-s" }):gsub("%s+$", "")
   if uname == "Darwin" then return "macos" end
   return uname:lower()
end

local function default_displays(platform)
   if platform == "macos" then return { "cocoa" } end
   if platform == "windows" then return { "win32" } end
   return { "x11", "wayland" }
end

local function parse_args(argv)
   local o = { titanc = os.getenv("TITANC") or "titanc", root = "build", jobs = tonumber(os.getenv("TITAN_JOBS") or "") or 4,
               apis = { "core", "es" }, extra = {}, dts_gen = os.getenv("TITAN_DTS_GEN") or "titan-dts-gen",
               node = os.getenv("TITAN_NODE") or "node", chrome = os.getenv("TITAN_CHROME"),
               cui_webgl = os.getenv("GPU_CUI_WEBGL_BINDINGS"), displays = nil }
   local i = 1
   while i <= #argv do
      local a = argv[i]
      local function value()
         i = i + 1
         return argv[i] or fail(a .. " needs a value")
      end
      if a == "--" then
         for j = i + 1, #argv do o.extra[#o.extra + 1] = argv[j] end
         break
      elseif a == "--titanc" then o.titanc = value()
      elseif a == "--root" then o.root = value()
      elseif a == "--output" then o.output = value()
      elseif a == "--jobs" then o.jobs = tonumber(value()) or fail("--jobs needs a number")
      elseif a == "--target" then
         o.target = value()
         if o.target ~= "browser" then fail("--target takes browser") end
      elseif a == "--api" then
         o.apis = {}
         for name in value():gmatch("[^,]+") do
            if name ~= "core" and name ~= "es" then fail("--api takes core, es or core,es") end
            o.apis[#o.apis + 1] = name
         end
      elseif a == "--dts-gen" then o.dts_gen = value()
      elseif a == "--node" then o.node = value()
      elseif a == "--chrome" then o.chrome = value()
      elseif a == "--cui-webgl" then o.cui_webgl = value()
      elseif a == "--cui" then o.cui = value()
      elseif a == "--from" then o.from = value()
      elseif a == "--to" then o.to = value()
      elseif a == "--display" then
         o.displays = {}
         for name in value():gmatch("[^,]+") do
            if name ~= "x11" and name ~= "wayland" and name ~= "cocoa" and name ~= "win32" then
               fail("--display takes x11, wayland, cocoa, win32 (comma-separated)")
            end
            o.displays[#o.displays + 1] = name
         end
      elseif a == "-v" then VERBOSE = true
      elseif a:sub(1, 1) ~= "-" and not o.command then o.command = a
      else fail("unknown option " .. a) end
      i = i + 1
   end
   if not o.command then
      fail("no command (build, lint, tests, test, gen, gen-check, audit-linux, cui-tests, cui-test, examples, "
           .. "consumer, stage, stage-browser, print-out)")
   end
   o.profile = os.getenv("TITAN_BUILD_PROFILE") or "production"
   if o.profile ~= "production" and o.profile ~= "validation" then
      fail("TITAN_BUILD_PROFILE is production or validation")
   end
   o.platform = o.target == "browser" and "browser" or host_platform()
   if not o.displays then o.displays = default_displays(o.platform) end
   o.out = o.output or (o.root .. "/" .. o.platform .. "-" .. o.profile)
   o.env = { "TITAN_BUILD_PROFILE=" .. o.profile }
   if o.cui then o.env[#o.env + 1] = "TITAN_PATH_0_6=" .. o.cui .. ";;" end
   return o
end

local function titanc(o, args, extra_env)
   local argv = { o.titanc, "--incremental", "-j", tostring(o.jobs) }
   if o.target == "browser" then append(argv, { "-T", "browser" }) end
   local env = extra_env or o.env
   run(append(argv, args), env)
end

local function with_gpu_provider(o)
   local path = o.out .. (o.cui and (";" .. o.cui) or "") .. ";;"
   return { "TITAN_BUILD_PROFILE=" .. o.profile, "TITAN_PATH_0_6=" .. path }
end

local function c_sources(list)
   local args = {}
   for i = 1, #list do append(args, { "--c-source", ROOT .. "/" .. list[i] }) end
   return args
end

local function cmd_build(o)
   local args = { "-q", "--tree", ROOT .. "/src", "-o", o.out, "-I", ROOT .. "/src" }
   if o.target == "browser" then
      append(args, BROWSER_ROOTS)
   else
      append(args, c_sources(NATIVE_C))
      append(args, NATIVE_ROOTS)
   end
   titanc(o, args)
   io.write("provider: ", o.out,
      o.target == "browser" and "/gpu.a (browser)\n" or (WINDOWS and "/gpu.dll\n" or "/gpu.so, gpu.a\n"))
end

local LINT = { "--lint", "--lint-enable=all", "--lint-deny=warnings", "--lint-deny=hints" }

local function cmd_lint(o)
   local argv = { o.titanc }
   append(argv, LINT)
   if o.target == "browser" then append(argv, { "-T", "browser" }) end
   append(argv, { "-t", ROOT .. "/src", "-I", ROOT .. "/src" })
   append(argv, o.target == "browser" and BROWSER_ROOTS or NATIVE_ROOTS)
   run(argv, o.env)
   local tests = { o.titanc }
   append(tests, LINT)
   if o.target == "browser" then append(tests, { "-T", "browser" }) end
   append(tests, { "--test", "--test-dir", ROOT .. "/tests", "-t", ROOT .. "/src;" .. ROOT .. "/tests",
                   "-I", ROOT .. "/src", "-I", ROOT .. "/tests" })
   -- Keep source imports and their dependants on one interface even when an older gpu
   -- provider is installed in the SDK (the white-box suites also import gpu.titan).
   append(tests, o.target == "browser" and BROWSER_ROOTS or NATIVE_ROOTS)
   append(tests, TEST_SUPPORT)
   run(tests, o.env)
   if o.target ~= "browser" then
      -- The gpu.cui suites (with the issue #1 scene they import) and the examples.
      local cui_tests = { o.titanc }
      append(cui_tests, LINT)
      append(cui_tests, { "--test", "--test-dir", ROOT .. "/tests-cui", "-t",
                          ROOT .. "/src;" .. ROOT .. "/tests-cui;" .. ROOT .. "/examples/viewport-demo",
                          "-I", ROOT .. "/src" })
      append(cui_tests, NATIVE_ROOTS)
      append(cui_tests, { "app_support", "iso_room" })
      run(cui_tests, o.env)
      for _, example in ipairs({ "viewport-demo", "gpu-only", "gravity-assist" }) do
         local argv2 = { o.titanc }
         append(argv2, LINT)
         append(argv2, { "-t", ROOT .. "/src;" .. ROOT .. "/examples/" .. example, "-I", ROOT .. "/src" })
         append(argv2, NATIVE_ROOTS)
         argv2[#argv2 + 1] = "main"
         run(argv2, o.env)
      end
   else
      local grav = { o.titanc }
      append(grav, LINT)
      append(grav, { "-T", "browser", "-t", ROOT .. "/src;" .. ROOT .. "/examples/gravity-assist",
                     "-I", ROOT .. "/src" })
      append(grav, BROWSER_ROOTS)
      grav[#grav + 1] = "main"
      run(grav, o.env)
   end
   io.write("lint", o.target == "browser" and " (browser)" or "", ": clean\n")
end

local function read_file(path)
   local f = io.open(path, "rb")
   if not f then return nil end
   local data = f:read("a")
   f:close()
   return data
end

local function write_file(path, data)
   local f = io.open(path, "wb") or fail("cannot write " .. path)
   f:write(data)
   f:close()
end

local function absolute(path)
   if path:sub(1, 1) == "/" then return path end
   return (capture({ "pwd" }):gsub("%s+$", "")) .. "/" .. path
end

-- The members gpu-webgl.d.ts and gpu-capture.d.ts grant: WebGL2RenderingContext methods and
-- WebGLActiveInfo properties.
local function granted_members()
   local methods, props = {}, {}
   for _, g in ipairs(GEN) do
      local text = read_file(ROOT .. "/" .. g.input) or fail("missing " .. g.input)
      for iface, body in text:gmatch("declare%s+interface%s+([%w_]+)%s*(%b{})") do
         if iface == "WebGL2RenderingContext" then
            for name in body:gmatch("\n%s*([%a_][%w_]*)%s*%(") do methods[name] = g.input end
         elseif iface == "WebGLActiveInfo" then
            for name in body:gmatch("readonly%s+([%a_][%w_]*)%s*:") do props[name] = g.input end
         end
      end
   end
   return methods, props
end

-- The members the browser backend reaches: invoked by name, listed in its CREATORS/DELETERS
-- tables, called by the sinks it uses, and the WebGLActiveInfo properties it reads.
local function used_members()
   local methods, props = {}, {}
   for _, path in ipairs(BROWSER_BACKEND) do
      local text = read_file(ROOT .. "/" .. path) or fail("missing " .. path)
      for name in text:gmatch(':invoke%(%s*"([%w_]+)"') do methods[name] = path end
      for list in text:gmatch("local const [%u_]+: {string} = (%b{})") do
         for name in list:gmatch('"([%w_]+)"') do methods[name] = path end
      end
      for sink in text:gmatch("browser%.(webgl_[%w_]+)%(") do
         methods[SINK_METHODS[sink] or fail(path .. " calls the unlisted sink browser." .. sink)] = path
      end
      for name in text:gmatch(':get%(%s*"([%w_]+)"') do props[name] = path end
   end
   return methods, props
end

local function difference(a, b)
   local out = {}
   for k in pairs(a) do if not b[k] then out[#out + 1] = k end end
   table.sort(out)
   return out
end

local function cmd_gen(o, check)
   local scratch = os.tmpname()
   os.remove(scratch)
   run({ "mkdir", scratch })
   local stale = {}
   for _, g in ipairs(GEN) do
      local ok = run({ o.dts_gen, "-q", "-m", g.module, "-o", scratch, ROOT .. "/" .. g.input }, nil, true)
      if not ok then
         run({ "rm", "-rf", scratch })
         fail("titan-dts-gen failed for " .. g.input)
      end
      local made = read_file(scratch .. "/" .. g.module:gsub("%.", "/") .. ".bindings.mjs")
      if not made then
         run({ "rm", "-rf", scratch })
         fail("titan-dts-gen wrote no bindings for " .. g.input)
      end
      if check then
         if read_file(ROOT .. "/" .. g.output) ~= made then stale[#stale + 1] = g.output end
      else
         write_file(ROOT .. "/" .. g.output, made)
         io.write("wrote ", g.output, "\n")
      end
   end
   run({ "rm", "-rf", scratch })
   local granted, granted_props = granted_members()
   local used, used_props = used_members()
   local problems = {}
   for _, m in ipairs(difference(used, granted)) do problems[#problems + 1] = "invoked, not granted: " .. m end
   for _, m in ipairs(difference(granted, used)) do problems[#problems + 1] = "granted, never invoked: " .. m end
   for _, p in ipairs(difference(used_props, granted_props)) do problems[#problems + 1] = "read, not granted: WebGLActiveInfo." .. p end
   for _, p in ipairs(difference(granted_props, used_props)) do problems[#problems + 1] = "granted, never read: WebGLActiveInfo." .. p end
   for _, path in ipairs(stale) do problems[#problems + 1] = "stale: " .. path .. " (run make gen)" end
   if #problems > 0 then fail("gen-check:\n  " .. table.concat(problems, "\n  ")) end
   local n = 0
   for _ in pairs(granted) do n = n + 1 end
   io.write(check and "gen-check: up to date; " or "gen: ", n, " WebGL2 methods granted and invoked, ",
            "WebGLActiveInfo { ", table.concat(difference(granted_props, {}), ", "), " }\n")
end

local function test_exe(o)
   return o.out .. "/tests/gpu-tests"
end

local function suite_args(o)
   return { "-q", "--test", "-o", o.out .. "/tests", "--tree", ROOT .. "/src;" .. ROOT .. "/tests",
            "-I", ROOT .. "/src", "-I", ROOT .. "/tests" }
end

local function cmd_tests(o)
   if o.target == "browser" then
      titanc(o, append(suite_args(o), { "--test-dir", ROOT .. "/tests", "--test-exclude", BROWSER_GATES,
                                        "--exe", test_exe(o) .. ".mjs" }))
      titanc(o, append(suite_args(o), { "--exe", o.out .. "/tests/gpu-grants.mjs", BROWSER_GATES }))
      return
   end
   local args = append(suite_args(o), { "--test-dir", ROOT .. "/tests", "--exe", test_exe(o) })
   append(args, c_sources(NATIVE_C))
   append(args, c_sources(TEST_C))
   titanc(o, args)
end

-- Minimal JSON for the runner's plan.
local function json(v)
   if type(v) == "string" then
      return '"' .. v:gsub('[%c"\\]', function (c) return ("\\u%04x"):format(c:byte()) end) .. '"'
   end
   local parts = {}
   if v.array then
      for i = 1, #v.array do parts[i] = json(v.array[i]) end
      return "[" .. table.concat(parts, ",") .. "]"
   end
   local keys = {}
   for k in pairs(v) do keys[#keys + 1] = k end
   table.sort(keys)
   for i, k in ipairs(keys) do parts[i] = json(k) .. ":" .. json(v[k]) end
   return "{" .. table.concat(parts, ",") .. "}"
end

local function cui_webgl_bindings(o)
   local path = o.cui_webgl or (ROOT .. "/../titan-cui/gen/browser/cui-webgl.bindings.mjs")
   if not read_file(path) then
      fail("the CUI-grants-only gate needs CUI's generated cui-webgl.bindings.mjs: none at " .. path ..
           " (pass --cui-webgl FILE or set GPU_CUI_WEBGL_BINDINGS)")
   end
   return absolute(path)
end

local function browser_runs(o)
   if not o.chrome then fail("the browser suites need Chromium: --chrome PATH or $TITAN_CHROME") end
   local cui = cui_webgl_bindings(o)
   local cui_dir, cui_file = cui:match("^(.*)/([^/]+)$")
   local webgl, capture_grant = "/web/gpu-webgl.bindings.mjs", "/web/gpu-capture.bindings.mjs"
   local function gate(name, grants, modules)
      return { name = name, image = "/out/gpu-grants.mjs", modules = { array = modules },
               args = { array = { "-f", "^grants_test[.]test_" .. name .. "$" } }, env = { GPU_TEST_GRANTS = grants } }
   end
   local plan = {
      chrome = o.chrome,
      mounts = { ["/"] = absolute(ROOT), ["/out/"] = absolute(o.out .. "/tests"), ["/cui/"] = cui_dir },
      runs = { array = {
         { name = "conformance", image = "/out/gpu-tests.mjs", modules = { array = { webgl, capture_grant } },
           args = { array = o.extra }, env = { GPU_TEST_GRANTS = "full" } },
         gate("without_gpu_grants", "none", {}),
         gate("cui_grants_only", "cui", { "/cui/" .. cui_file }),
         gate("capture_not_composed", "nocapture", { webgl }),
         { name = "uncaught_gpu_error", image = "/out/gpu-grants.mjs", modules = { array = {} },
           args = { array = { "-f", "^grants_test[.]test_uncaught_gpu_error$" } },
           env = { GPU_TEST_GRANTS = "uncaught" },
           expect_fail_output = "gpu.probe: formatted uncaught error" },
      } },
   }
   local path = o.out .. "/tests/browser-plan.json"
   write_file(path, json(plan) .. "\n")
   return path
end

local function cmd_test(o)
   cmd_tests(o)
   if o.target == "browser" then
      if not run({ o.node, ROOT .. "/tests/browser/run.mjs", browser_runs(o) }, nil, true) then fail("tests failed") end
      return
   end
   local failed = false
   for _, api in ipairs(o.apis) do
      io.write("== conformance on ", api == "es" and "OpenGL ES 3" or "OpenGL 3.3 core",
               os.getenv("LIBGL_ALWAYS_SOFTWARE") == "1" and " (llvmpipe)" or "", "\n")
      io.flush()
      local argv = append({ test_exe(o) }, o.extra)
      if not run(argv, { "GPU_TEST_API=" .. api }, true) then failed = true end
   end
   if failed then fail("tests failed") end
end

local ALLOWED_NEEDED = { ["libc.so.6"] = true, ["libm.so.6"] = true, ["libgcc_s.so.1"] = true }

local function is_forbidden_gl_symbol(sym)
   local base = sym:gsub("@.*$", "")
   return base:match("^gl[A-Z]") ~= nil or base:match("^egl[A-Z]") ~= nil
       or base:match("^glX") ~= nil or base:match("^wgl") ~= nil
end

local function cmd_audit_linux(o)
   if o.platform ~= "linux" then fail("audit-linux runs on linux") end
   local so = o.out .. "/gpu.so"
   local ar = o.out .. "/gpu.a"
   local dyn = capture({ "readelf", "-d", so })
   local needed = {}
   for lib in dyn:gmatch("%(NEEDED%)%s+Shared library: %[([^%]]+)%]") do
      needed[#needed + 1] = lib
      if not ALLOWED_NEEDED[lib] then fail(so .. " needs " .. lib) end
   end
   local undefined = capture({ "nm", "-D", "--undefined-only", so })
   for sym in undefined:gmatch("%s+U%s+([^\r\n]+)") do
      if is_forbidden_gl_symbol(sym) then fail(so .. " imports " .. sym) end
   end
   local ar_undef = capture({ "nm", "-u", ar })
   for sym in ar_undef:gmatch("%s+U%s+([^\r\n]+)") do
      if is_forbidden_gl_symbol(sym) then fail(ar .. " references undefined " .. sym) end
   end
   io.write("audit-linux: ", so, " NEEDED = ", table.concat(needed, ", "), "; ", so, " and ", ar,
            " import no GL/EGL symbol\n")
end

-- gpu.cui suites (tests-cui) and the examples -------------------------------------------------------

local function cui_test_exe(o)
   return o.out .. "/cui-tests/gpu-cui-tests" .. (WINDOWS and ".exe" or "")
end
local function cmd_cui_tests(o)
   if o.target == "browser" then fail("cui-tests are native") end
   local tree = ROOT .. "/src;" .. ROOT .. "/tests-cui;" .. ROOT .. "/examples/viewport-demo"
   local args = { "-q", "--test", "-o", o.out .. "/cui-tests", "--tree", tree, "-I", ROOT .. "/src",
                  "--test-dir", ROOT .. "/tests-cui", "--exe", cui_test_exe(o) }
   append(args, c_sources(NATIVE_C))
   titanc(o, args)
end

local function have(cmd)
   return os.execute("command -v " .. cmd .. " >/dev/null 2>&1") == true
end

-- Runs argv where windows open on display d: "x11" under an Xvfb server of its own, "wayland"
-- under a headless cage compositor of its own, each with an empty private XDG_RUNTIME_DIR and
-- the desktop's display variables unset (as titan-cui's own suites run).
local function run_on_display(d, argv, env)
   if d == "x11" and not have("xvfb-run") then fail("X11 runs need xvfb-run") end
   if d == "wayland" and not have("cage") then fail("Wayland runs need cage, a headless wlroots compositor") end
   local p = io.popen("mktemp -d /tmp/gpu-xdg.XXXXXX", "r") or fail("mktemp")
   local xdg = p:read("a"):gsub("%s+$", "")
   p:close()
   os.execute("chmod 700 " .. quote(xdg))
   local cmd = { "env", "-u", "DISPLAY", "-u", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR=" .. xdg }
   append(cmd, env or {})
   local ok
   if d == "wayland" then
      local status = xdg .. "/status"
      append(cmd, { "WLR_BACKENDS=headless", "WLR_LIBINPUT_NO_DEVICES=1", "WLR_RENDERER=pixman", "cage", "--",
                    "sh", "-c", "unset DISPLAY; " .. cmdline(argv) .. "; echo $? > " .. quote(status) })
      run(cmd, nil, true)
      local f = io.open(status, "r")
      ok = f ~= nil and (f:read("a") or ""):match("^%s*(%d+)") == "0"
      if f then f:close() end
   else
      append(cmd, { "xvfb-run", "-a", "-s", "-screen 0 1280x800x24 -noreset" })
      append(cmd, argv)
      ok = run(cmd, nil, true)
   end
   os.execute("rm -rf " .. quote(xdg))
   return ok
end

local function display_label(d)
   if d == "x11" then return "X11 (Xvfb)"
   elseif d == "wayland" then return "Wayland (cage)"
   elseif d == "cocoa" then return "Cocoa (macOS)"
   elseif d == "win32" then return "Win32 (Windows)"
   else return d end
end

local function cmd_cui_test(o)
   cmd_cui_tests(o)
   local failed = false
   for _, d in ipairs(o.displays) do
      io.write("== gpu.cui suites on ", display_label(d), "\n")
      io.flush()
      local env = { "CUI_BACKEND=" .. d, "GPU_CUI_DISPLAY=" .. d }
      -- The suites load cui's provider at run time too.
      if o.cui then env[#env + 1] = "TITAN_PATH_0_6=" .. o.cui .. ";;" end
      if os.getenv("GPU_SHOTS") then env[#env + 1] = "GPU_SHOTS=" .. os.getenv("GPU_SHOTS") end
      local ok
      if d == "x11" or d == "wayland" then
         local argv = { "timeout", "600", cui_test_exe(o) }
         append(argv, o.extra)
         ok = run_on_display(d, argv, env)
      else
         local argv = {}
         if not WINDOWS and have("timeout") then append(argv, { "timeout", "600" }) end
         argv[#argv + 1] = cui_test_exe(o)
         append(argv, o.extra)
         ok = run(argv, env, true)
      end
      if not ok then failed = true end
   end
   if failed then fail("gpu.cui suites failed") end
end

local function file_exists(path)
   local f = io.open(path, "rb")
   if f then f:close(); return true end
   return false
end

local function find_cui_browser_bindings(o)
   local candidates = {}
   if o.cui then
      candidates[#candidates + 1] = o.cui .. "/cui"
      candidates[#candidates + 1] = o.cui .. "/../../../gen/browser"
      candidates[#candidates + 1] = o.cui .. "/../../gen/browser"
   end
   if o.cui_webgl then
      local dir = o.cui_webgl:match("^(.*)[/\\][^/\\]+$")
      if dir then candidates[#candidates + 1] = dir end
   end
   candidates[#candidates + 1] = ROOT .. "/../titan-cui/gen/browser"
   local sdk_root = capture({ o.titanc, "--print-root" }):gsub("[\r\n]+$", "")
   candidates[#candidates + 1] = sdk_root .. "/lib/titan-browser/0.6/cui"
   for _, dir in ipairs(candidates) do
      if file_exists(dir .. "/cui.bindings.mjs")
         and file_exists(dir .. "/cui-page.bindings.mjs")
         and file_exists(dir .. "/cui-webgl.bindings.mjs") then
         return dir
      end
   end
   fail("cannot locate titan-cui browser binding manifests (cui{,-page,-webgl}.bindings.mjs); pass --cui or --cui-webgl")
end

local function mkdir_p_early(dir)
   if WINDOWS then
      os.execute('mkdir "' .. dir:gsub("/", "\\") .. '" 2>nul')
   else
      run({ "mkdir", "-p", dir })
   end
end

local function cmd_examples(o)
   local penv = with_gpu_provider(o)
   if o.target == "browser" then
      local gdir = o.out .. "/examples/gravity-assist"
      local www = gdir .. "/www"
      mkdir_p_early(www .. "/cui")
      mkdir_p_early(www .. "/gpu")
      titanc(o, { "-q", "-T", "browser", "-o", gdir .. "/obj", "--tree",
                  ROOT .. "/examples/gravity-assist",
                  "--exe", www .. "/gravity-assist.mjs", "main" }, penv)
      local cui_dir = find_cui_browser_bindings(o)
      for _, name in ipairs({ "cui.bindings.mjs", "cui-page.bindings.mjs", "cui-webgl.bindings.mjs" }) do
         write_file(www .. "/cui/" .. name, read_file(cui_dir .. "/" .. name) or fail("missing " .. cui_dir .. "/" .. name))
      end
      write_file(www .. "/gpu/gpu-webgl.bindings.mjs",
                 read_file(ROOT .. "/web/gpu-webgl.bindings.mjs") or fail("missing web/gpu-webgl.bindings.mjs"))
      write_file(www .. "/index.html",
                 read_file(ROOT .. "/examples/gravity-assist/host.html") or fail("missing examples/gravity-assist/host.html"))
      write_file(www .. "/host.mjs",
                 read_file(ROOT .. "/examples/gravity-assist/host.mjs") or fail("missing examples/gravity-assist/host.mjs"))
      io.write("examples (browser): ", www, "/gravity-assist.mjs\n")
      return
   end
   local exe_suffix = WINDOWS and ".exe" or ""
   local demo = { "-q", "-o", o.out .. "/examples/viewport-demo.out", "--tree",
                  ROOT .. "/src;" .. ROOT .. "/examples/viewport-demo", "-I", ROOT .. "/src",
                  "--exe", o.out .. "/examples/viewport-demo" .. exe_suffix }
   append(demo, c_sources(NATIVE_C))
   append(demo, { "main" })
   titanc(o, demo)
   local only = { "-q", "-o", o.out .. "/examples/gpu-only.out", "--tree", ROOT .. "/src;" .. ROOT .. "/examples/gpu-only",
                  "-I", ROOT .. "/src", "--exe", o.out .. "/examples/gpu-only" .. exe_suffix }
   append(only, c_sources(NATIVE_C))
   append(only, { "main" })
   titanc(o, only)
   local grav_dir = o.out .. "/examples/gravity-assist"
   mkdir_p_early(grav_dir)
   titanc(o, { "-q", "-o", grav_dir .. "/obj", "--tree", ROOT .. "/examples/gravity-assist",
               "--exe", grav_dir .. "/gravity-assist" .. exe_suffix, "main" }, penv)
   io.write("examples: ", o.out, "/examples/viewport-demo, ", o.out, "/examples/gpu-only, ",
            grav_dir, "/gravity-assist\n")
end

-- examples/gpu-only built against the provider in <out> plus an isolated titan-only directory
-- (explicitly excluding cui.*, with NO trailing `;;` SDK fallback), so an accidental import of
-- cui through gpu would fail to resolve even when titan-cui is installed in the SDK tree.
local function cmd_consumer(o)
   if o.target == "browser" then fail("consumer is native here") end
   local sdk_root = capture({ o.titanc, "--print-root" }):gsub("[\r\n]+$", "")
   local sdk_lib = sdk_root .. "/lib/titan/0.6"
   local isolated = o.out .. "/consumer-titan-only"
   if not WINDOWS then os.execute("rm -rf " .. quote(isolated)) end
   mkdir_p_early(isolated)
   local titan_files = WINDOWS and { "titan.dll", "libtitan.a", "libtitan.dll.a", "titan.lib", "sdk-digests" }
                                or { "titan.so", "titan.a", "libtitan.a", "sdk-digests" }
   for _, f in ipairs(titan_files) do
      local src_path = sdk_lib .. "/" .. f
      if file_exists(src_path) then
         if WINDOWS then
            write_file(isolated .. "/" .. f, read_file(src_path) or fail("missing " .. src_path))
         else
            run({ "ln", "-sf", src_path, isolated .. "/" .. f })
         end
      end
   end
   local titan_path = o.out .. ";" .. isolated
   local run_path = WINDOWS and ("!;!/../lib/titan/0.6;" .. titan_path) or titan_path
   local env = { "TITAN_BUILD_PROFILE=" .. o.profile, "TITAN_PATH_0_6=" .. titan_path }
   local modes = WINDOWS and { "dynamic" } or { "dynamic", "static" }
   local exe_suffix = WINDOWS and ".exe" or ""
   for _, mode in ipairs(modes) do
      local dir = o.out .. "/consumer-" .. mode
      local exe = dir .. "/gpu-only" .. exe_suffix
      local argv = { o.titanc, "-q", "-o", dir, "--tree", ROOT .. "/examples/gpu-only", "--exe", exe }
      if mode == "static" then argv[#argv + 1] = "--static" end
      argv[#argv + 1] = "main"
      run(argv, env)
      run({ exe }, { "TITAN_PATH_0_6=" .. run_path })
      if o.platform == "linux" then
         local dyn = capture({ "readelf", "-d", exe })
         for lib in dyn:gmatch("%(NEEDED%)%s+Shared library: %[([^%]]+)%]") do
            if lib:match("cui") or lib:match("GL") or lib:match("EGL") then fail(exe .. " needs " .. lib) end
         end
         if mode == "static" then
            local syms = capture({ "nm", "--defined-only", exe })
            for sym in syms:gmatch("%s[TtWwBbDdRr]%s+([^\r\n]+)") do
               if sym:match("^cui_") or sym:match("^titan_mod_cui") then
                  fail(exe .. " statically linked CUI symbol " .. sym)
               end
            end
         end
      end
      io.write("consumer (", mode, "): ", exe, " built and ran with zero cui on TITAN_PATH_0_6\n")
   end
end

-- Rock staging ------------------------------------------------------------------------------------

local function copy_file(from, to)
   write_file(to, read_file(from) or fail("missing " .. from))
end

local function mkdir_p(dir)
   if WINDOWS then
      os.execute('mkdir "' .. dir:gsub("/", "\\") .. '" 2>nul')
   else
      run({ "mkdir", "-p", dir })
   end
end

local function check_browser_archive(path, archive)
   if archive:sub(1, 8) ~= "!<arch>\n" then fail(path .. " is not an ar archive") end
   local pos, count, longnames = 9, 0, ""
   while pos + 59 <= #archive do
      local header = archive:sub(pos, pos + 59)
      local size = tonumber((header:sub(49, 58):gsub("%s+$", "")))
      if not size or header:sub(59, 60) ~= "`\n" then fail(path .. ": bad ar member header") end
      local name, data = header:sub(1, 16):gsub("%s+$", ""), pos + 60
      local skip = 0
      if name == "//" then
         longnames = archive:sub(data, data + size - 1)
         name = nil
      elseif name == "/" or name == "/SYM64/" or name:match("^__%.SYMDEF") then
         name = nil
      elseif name:match("^#1/%d+$") then
         skip = tonumber(name:sub(4))
         name = archive:sub(data, data + skip - 1):gsub("%z+$", "")
      elseif name:match("^/%d+$") then
         name = (longnames:sub(tonumber(name:sub(2)) + 1):match("^([^\n]*)"):gsub("/$", ""))
      else
         name = name:gsub("/$", "")
      end
      if name then
         if archive:sub(data + skip, data + skip + 7) ~= "\0asm\1\0\0\0" then
            fail(path .. ": member " .. name .. " is not WebAssembly version 1")
         end
         count = count + 1
      end
      pos = data + size + size % 2
   end
   if count == 0 then fail(path .. " has no WebAssembly members") end
   return count
end

-- The native rock: the provider into <to>/dist/modules, which titan-install publishes.
local function cmd_stage(o)
   local from, to = o.from or fail("stage needs --from DIR"), o.to or fail("stage needs --to DIR")
   mkdir_p(to .. "/dist/modules")
   local files = WINDOWS and { "gpu.dll" } or { "gpu.so", "gpu.a" }
   for _, f in ipairs(files) do copy_file(from .. "/" .. f, to .. "/dist/modules/" .. f) end
   copy_file(ROOT .. "/LICENSE", to .. "/LICENSE")
   io.write("stage: ", to, "/dist/modules (", table.concat(files, ", "), ") and ", to, "/LICENSE\n")
end

-- The browser rock: gpu.a (every member WebAssembly) into <to> (dist/browser) and the
-- manifests into <to>/gpu/, which titan-install publishes below lib/titan-browser/0.6/.
local function cmd_stage_browser(o)
   local from, to = o.from or fail("stage-browser needs --from DIR"), o.to or fail("stage-browser needs --to DIR")
   local archive_path = from .. "/gpu.a"
   local archive = read_file(archive_path) or fail("no browser provider " .. archive_path)
   local members = check_browser_archive(archive_path, archive)
   mkdir_p(to .. "/gpu")
   write_file(to .. "/gpu.a", archive)
   copy_file(ROOT .. "/web/gpu-webgl.bindings.mjs", to .. "/gpu/webgl.bindings.mjs")
   copy_file(ROOT .. "/web/gpu-capture.bindings.mjs", to .. "/gpu/capture.bindings.mjs")
   copy_file(ROOT .. "/LICENSE", to .. "/gpu/LICENSE")
   io.write(("stage-browser: %s/gpu.a (%d WebAssembly members), %s/gpu/{webgl,capture}.bindings.mjs and LICENSE\n"):format(
      to, members, to))
end


local o = parse_args(arg)
if o.command == "build" then cmd_build(o)
elseif o.command == "lint" then cmd_lint(o)
elseif o.command == "tests" then cmd_tests(o)
elseif o.command == "test" then cmd_test(o)
elseif o.command == "gen" then cmd_gen(o, false)
elseif o.command == "gen-check" then cmd_gen(o, true)
elseif o.command == "audit-linux" then cmd_audit_linux(o)
elseif o.command == "cui-tests" then cmd_cui_tests(o)
elseif o.command == "cui-test" then cmd_cui_test(o)
elseif o.command == "examples" then cmd_examples(o)
elseif o.command == "consumer" then cmd_consumer(o)
elseif o.command == "stage" then cmd_stage(o)
elseif o.command == "stage-browser" then cmd_stage_browser(o)
elseif o.command == "print-out" then io.write(o.out, "\n")
else fail("unknown command " .. o.command) end
