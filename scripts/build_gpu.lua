-- titan-gpu's build: the `gpu` provider and its test suites, with titanc. No CMake.
--
--   lua scripts/build_gpu.lua <command> [options] [-- test-args...]
--
-- Commands:
--   build        the provider: <out>/gpu.so and gpu.a (--target browser: <out>/gpu.a)
--   lint         strict lint (every rule on, warnings and hints denied) of the provider modules
--                and the test suites
--   tests        build <out>/tests/gpu-tests (the native conformance suites on the test-only
--                surfaceless EGL host)
--   test         tests, then run them on each API of --api (arguments after -- go to the runner)
--   audit-linux  linux: the provider needs no GL, EGL or window-system library (NEEDED is libc,
--                libm and libgcc_s only; no gl*/egl* symbol is imported)
--   print-out    the output directory these options select
--
-- Options:
--   --titanc PATH     compiler driver ($TITANC, else titanc)
--   --root DIR        output root (default build); output is <DIR>/<platform>-<profile>
--   --output DIR      exact output directory (overrides --root)
--   --jobs N          parallel jobs ($TITAN_JOBS, else 4)
--   --target browser  the WebAssembly provider
--   --api LIST        test: core, es or core,es (default core,es): GPU_TEST_API of each run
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

-- The provider's modules, per target. Slices add theirs here (gpu.math, gpu.mesh, gpu.batch,
-- gpu.cui).
local NATIVE_ROOTS = { "gpu" }
local BROWSER_ROOTS = { "gpu" }
-- Private C of the native backend (not installed; compiled into the provider).
local NATIVE_C = { "src/gpu/gl.c" }
-- The test-only EGL host and the suites (tests/*_test.titan).
local TEST_C = { "tests/egl_host/host.c" }
local TEST_SUPPORT = { "egl_host", "gpu_support" }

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
   for i = 1, #argv do parts[i] = quote(argv[i]) end
   local line = table.concat(parts, " ")
   if env and #env > 0 and not WINDOWS then
      local pre = {}
      for i = 1, #env do pre[i] = quote(env[i]) end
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

local function parse_args(argv)
   local o = { titanc = os.getenv("TITANC") or "titanc", root = "build", jobs = tonumber(os.getenv("TITAN_JOBS") or "") or 4,
               apis = { "core", "es" }, extra = {} }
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
      elseif a == "-v" then VERBOSE = true
      elseif a:sub(1, 1) ~= "-" and not o.command then o.command = a
      else fail("unknown option " .. a) end
      i = i + 1
   end
   if not o.command then fail("no command (build, lint, tests, test, audit-linux, print-out)") end
   o.profile = os.getenv("TITAN_BUILD_PROFILE") or "production"
   if o.profile ~= "production" and o.profile ~= "validation" then
      fail("TITAN_BUILD_PROFILE is production or validation")
   end
   o.platform = o.target == "browser" and "browser" or host_platform()
   o.out = o.output or (o.root .. "/" .. o.platform .. "-" .. o.profile)
   o.env = { "TITAN_BUILD_PROFILE=" .. o.profile }
   return o
end

local function titanc(o, args)
   local argv = { o.titanc, "--incremental", "-j", tostring(o.jobs) }
   if o.target == "browser" then append(argv, { "-T", "browser" }) end
   run(append(argv, args), o.env)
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
   io.write("provider: ", o.out, o.target == "browser" and "/gpu.a (browser)\n" or "/gpu.so, gpu.a\n")
end

local LINT = { "--lint", "--lint-enable=all", "--lint-deny=warnings", "--lint-deny=hints" }

local function cmd_lint(o)
   local argv = { o.titanc }
   append(argv, LINT)
   if o.target == "browser" then append(argv, { "-T", "browser" }) end
   append(argv, { "-t", ROOT .. "/src", "-I", ROOT .. "/src" })
   append(argv, o.target == "browser" and BROWSER_ROOTS or NATIVE_ROOTS)
   run(argv, o.env)
   if o.target ~= "browser" then
      local tests = { o.titanc }
      append(tests, LINT)
      append(tests, { "--test", "--test-dir", ROOT .. "/tests", "-t", ROOT .. "/src;" .. ROOT .. "/tests",
                      "-I", ROOT .. "/src", "-I", ROOT .. "/tests" })
      append(tests, TEST_SUPPORT)
      run(tests, o.env)
   end
   io.write("lint: clean\n")
end

local function test_exe(o)
   return o.out .. "/tests/gpu-tests"
end

local function cmd_tests(o)
   if o.target == "browser" then fail("the browser suites are not built by this command yet") end
   local args = { "-q", "--test", "-o", o.out .. "/tests", "--tree", ROOT .. "/src;" .. ROOT .. "/tests",
                  "-I", ROOT .. "/src", "-I", ROOT .. "/tests", "--test-dir", ROOT .. "/tests",
                  "--exe", test_exe(o) }
   append(args, c_sources(NATIVE_C))
   append(args, c_sources(TEST_C))
   titanc(o, args)
end

local function cmd_test(o)
   cmd_tests(o)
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

local function cmd_audit_linux(o)
   if o.platform ~= "linux" then fail("audit-linux runs on linux") end
   local so = o.out .. "/gpu.so"
   local dyn = capture({ "readelf", "-d", so })
   local needed = {}
   for lib in dyn:gmatch("%(NEEDED%)%s+Shared library: %[([^%]]+)%]") do
      needed[#needed + 1] = lib
      if not ALLOWED_NEEDED[lib] then fail(so .. " needs " .. lib) end
   end
   local undefined = capture({ "nm", "-D", "--undefined-only", so })
   for sym in undefined:gmatch("%s([%w_]+)\n") do
      if sym:match("^gl[A-Z]") or sym:match("^egl[A-Z]") or sym:match("^glX") or sym:match("^wgl") then
         fail(so .. " imports " .. sym)
      end
   end
   io.write("audit-linux: ", so, " NEEDED = ", table.concat(needed, ", "), "; no GL/EGL symbol imported\n")
end

local o = parse_args(arg)
if o.command == "build" then cmd_build(o)
elseif o.command == "lint" then cmd_lint(o)
elseif o.command == "tests" then cmd_tests(o)
elseif o.command == "test" then cmd_test(o)
elseif o.command == "audit-linux" then cmd_audit_linux(o)
elseif o.command == "print-out" then io.write(o.out, "\n")
else fail("unknown command " .. o.command) end
