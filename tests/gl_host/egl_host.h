/* Test-only OpenGL host for the gpu conformance suite: a surfaceless Mesa EGL context (desktop
 * OpenGL 3.3 core or OpenGL ES 3.0) resolved through dlopen, with no window system and nothing
 * linked. Its loader hands `gpu` counting wrappers for every entry point gpu/gl.h lists, so a
 * test can count GL calls, inject failures (a zero object name, an incomplete framebuffer, a GL
 * error, a context loss) and check the state `gpu` leaves (baseline B). Never shipped. */
#ifndef TITAN_GPU_EGL_HOST_H
#define TITAN_GPU_EGL_HOST_H

/* Makes a new context current (es: OpenGL ES 3.0, else desktop 3.3 core) with a width x height
 * pbuffer, destroying the previous one. Returns NULL, or what failed. */
const char *host_open(int es, int width, int height);
/* Destroys the context (and keeps EGL initialized). */
void host_close(void);
/* GL_VERSION | GL_RENDERER of the current context. */
const char *host_describe(void);

/* The loader for gpu.open_gl: counting wrappers for gpu's entry points, the plain
 * eglGetProcAddress result for any other name. */
void *host_proc(const char *name);

/* Counted calls: all of them, one entry point ("glDeleteBuffers"), or every entry point whose
 * name starts with `prefix` ("glDelete"). */
long long host_calls(void);
long long host_count(const char *name);
long long host_count_prefix(const char *prefix);

/* Failure injection (each fires once). */
void host_inject_zero(const char *name);          /* the next glGen<name>/glCreate<name> makes 0 (uncounted) */
void host_inject_status(unsigned status);         /* the next glCheckFramebufferStatus reports it */
/* After the nth call (from now) of `name`: action 1 marks the context lost (host_lost), action 2
 * makes the next glGetError report `code`. */
void host_inject_after(const char *name, int nth, int action, unsigned code);
/* The next call of `name` (glBufferSubData) does nothing and makes glGetError report `code`. */
void host_inject_fail(const char *name, unsigned code);
void host_clear_injections(void);
int host_lost(void);
void host_set_lost(int lost);

/* A GL error raised by the host itself (GL_INVALID_ENUM), and the host reading the flag. */
void host_make_error(void);
unsigned host_take_error(void);

/* Dirties every item of baseline B (and more): framebuffer, enables, masks, program, vertex
 * array, buffer bindings (array, uniform and indexed uniform, pixel pack/unpack, copy), pixel
 * store state, active unit, textures and samplers on units 0..7, viewport, depth range. */
void host_dirty(void);
/* Binds the host's own framebuffer (a complete RGBA8 width x height one) for drawing and reading,
 * or 0 for the default one; returns its name. */
unsigned host_bind_framebuffer(int own);
/* Checks the baseline gpu promises after a pass or factory: units and slots used, and the
 * framebuffer expected bound (0, or the host's). Returns "" or the list of deviations. */
const char *host_check_baseline(int units, int slots, unsigned framebuffer);
/* RGBA pixel (x, y from the bottom) of the framebuffer bound for reading, as 0xRRGGBBAA. */
unsigned host_pixel(int x, int y);

#endif
