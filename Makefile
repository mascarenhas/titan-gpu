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

BUILD_GPU = $(LUA) scripts/build_gpu.lua --titanc "$(TITANC)" --jobs $(TITAN_JOBS) \
	$(if $(OUTPUT),--output "$(OUTPUT)",--root "$(BUILD)")
BROWSER_OPTS = $(if $(CHROME),--chrome "$(CHROME)") $(if $(CUI_WEBGL),--cui-webgl "$(CUI_WEBGL)")

.PHONY: all build browser lint lint-browser tests test browser-tests browser-test gen gen-check audit-linux clean

all: build

build:
	$(BUILD_GPU) build

browser:
	$(BUILD_GPU) build --target browser

lint:
	$(BUILD_GPU) lint

lint-browser:
	$(BUILD_GPU) lint --target browser

tests:
	$(BUILD_GPU) tests

test:
	$(BUILD_GPU) test --api $(API) $(if $(TEST_ARGS),-- $(TEST_ARGS))

browser-tests:
	$(BUILD_GPU) tests --target browser

browser-test:
	$(BUILD_GPU) test --target browser $(BROWSER_OPTS) $(if $(TEST_ARGS),-- $(TEST_ARGS))

gen:
	$(BUILD_GPU) gen

gen-check:
	$(BUILD_GPU) gen-check

audit-linux: build
	$(BUILD_GPU) audit-linux

clean:
	rm -rf $(BUILD)
