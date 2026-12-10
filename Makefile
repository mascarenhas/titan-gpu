# Thin wrapper over scripts/build_gpu.lua; all build logic lives there.
#
#   make [build]               the native provider (gpu.so, gpu.a)
#   make browser               the browser provider (gpu.a; titanc --target browser, wasi-sdk 34)
#   make lint                  strict lint of the provider modules and the test suites
#   make lint-browser          the same for the browser target
#   make test [API=core,es] [TEST_ARGS=...]
#                              the native conformance suites on the test-only surfaceless EGL host,
#                              once per API; LIBGL_ALWAYS_SOFTWARE=1 selects llvmpipe
#   make browser-test [TEST_ARGS=...] [CHROME=...] [CUI_WEBGL=...]
#                              the browser suites in headless Chromium (WebGL2 on SwiftShader): every
#                              grant, then no gpu grant, CUI's grants only, and no capture grant
#   make gen                   regenerate web/*.bindings.mjs from web/*.d.ts (titan-dts-gen)
#   make gen-check             fail when web/*.bindings.mjs are stale, or the browser backend and
#                              the .d.ts grants disagree on the members invoked
#   make audit-linux           linux: the provider needs no GL, EGL or window-system library
#   make cui-test [DISPLAYS=x11,wayland] [TEST_ARGS=...]
#                              the gpu.cui suites and the issue #1 acceptance scene on a real
#                              cui.app.App, under a private Xvfb and a private headless cage
#   make examples              examples/viewport-demo and examples/gpu-only
#   make consumer              examples/gpu-only against the built provider alone (no cui), dynamic
#                              and --static
#
# gpu.cui imports cui: CUI=<dir> (CUI_BROWSER=<dir> for --target browser) names a titan-cui
# provider directory, else cui must be installed in the SDK tree.
#
# Outputs go to $(BUILD)/<platform>-<profile>/ (or exactly $(OUTPUT) when set).

LUA ?= lua
TITANC ?= titanc
TITAN_JOBS ?= 4
BUILD ?= build
OUTPUT ?=
API ?= core,es
TEST_ARGS ?=
CHROME ?=
CUI_WEBGL ?=
CUI ?=
CUI_BROWSER ?=
DISPLAYS ?= x11,wayland

BUILD_GPU0 = $(LUA) scripts/build_gpu.lua --titanc "$(TITANC)" --jobs $(TITAN_JOBS) \
	$(if $(OUTPUT),--output "$(OUTPUT)",--root "$(BUILD)")
BUILD_GPU = $(BUILD_GPU0) $(if $(CUI),--cui "$(CUI)")
BUILD_GPU_BROWSER = $(BUILD_GPU0) $(if $(CUI_BROWSER),--cui "$(CUI_BROWSER)")
BROWSER_OPTS = $(if $(CHROME),--chrome "$(CHROME)") $(if $(CUI_WEBGL),--cui-webgl "$(CUI_WEBGL)")

.PHONY: all build browser lint lint-browser tests test browser-tests browser-test gen gen-check audit-linux \
	cui-tests cui-test examples consumer doc-check clean

all: build

build:
	$(BUILD_GPU) build

browser:
	$(BUILD_GPU_BROWSER) build --target browser

lint:
	$(BUILD_GPU) lint

lint-browser:
	$(BUILD_GPU_BROWSER) lint --target browser

tests:
	$(BUILD_GPU) tests

test:
	$(BUILD_GPU) test --api $(API) $(if $(TEST_ARGS),-- $(TEST_ARGS))

browser-tests:
	$(BUILD_GPU_BROWSER) tests --target browser

browser-test:
	$(BUILD_GPU_BROWSER) test --target browser $(BROWSER_OPTS) $(if $(TEST_ARGS),-- $(TEST_ARGS))

gen:
	$(BUILD_GPU) gen

gen-check:
	$(BUILD_GPU) gen-check

audit-linux: build
	$(BUILD_GPU) audit-linux

cui-tests:
	$(BUILD_GPU) cui-tests

cui-test:
	$(BUILD_GPU) cui-test --display $(DISPLAYS) $(if $(TEST_ARGS),-- $(TEST_ARGS))

examples:
	$(BUILD_GPU) examples

consumer: build examples
	$(BUILD_GPU) consumer

doc-check:
	$(LUA) scripts/doc_check.lua --titanc "$(TITANC)" \
		$(if $(CUI),--cui "$(CUI)") $(if $(CUI_BROWSER),--cui-browser "$(CUI_BROWSER)")

clean:
	rm -rf $(BUILD)
