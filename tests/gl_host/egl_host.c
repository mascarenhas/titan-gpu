/* Test-only surfaceless EGL host for the gpu conformance suite (see host.h). */
#include "gl_host/egl_host.h"
#include "gpu/gl.h"

#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

typedef void *EGLDisplay, *EGLConfig, *EGLContext, *EGLSurface;
#define EGL_PLATFORM_SURFACELESS_MESA 0x31DD
#define EGL_NONE 0x3038
#define EGL_SURFACE_TYPE 0x3033
#define EGL_PBUFFER_BIT 0x0001
#define EGL_RENDERABLE_TYPE 0x3040
#define EGL_OPENGL_BIT 0x0008
#define EGL_OPENGL_ES3_BIT 0x0040
#define EGL_OPENGL_ES_API 0x30A0
#define EGL_OPENGL_API 0x30A2
#define EGL_RED_SIZE 0x3024
#define EGL_GREEN_SIZE 0x3023
#define EGL_BLUE_SIZE 0x3022
#define EGL_ALPHA_SIZE 0x3021
#define EGL_WIDTH 0x3057
#define EGL_HEIGHT 0x3056
#define EGL_CONTEXT_MAJOR_VERSION 0x3098
#define EGL_CONTEXT_MINOR_VERSION 0x30FB
#define EGL_CONTEXT_OPENGL_PROFILE_MASK 0x30FD
#define EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT 0x0001

static void *egl;
static EGLDisplay dpy;
static EGLContext ctx;
static EGLSurface surf;
static int host_es;
static void *(*GetProcAddress)(const char *);
static unsigned (*MakeCurrent)(EGLDisplay, EGLSurface, EGLSurface, EGLContext);
static unsigned (*DestroyContext)(EGLDisplay, EGLContext);
static unsigned (*DestroySurface)(EGLDisplay, EGLSurface);

/* Entry point ids, in gl.h order. */
#define ID_V(name, params, args) ID_##name,
#define ID_R(ret, name, params, args) ID_##name,
enum { GPU_GL_COMMON(ID_V, ID_R) GPU_GL_DESKTOP(ID_V) GPU_GL_ES(ID_V) ID_COUNT };

static long long counts[ID_COUNT];
static long long total;
static int zero_id = -1;
static int fail_id = -1;
static unsigned fail_code;
static unsigned status_inject;
static int trigger_id = -1, trigger_left, trigger_action;
static unsigned trigger_code, synthetic_error;
static int lost;

static void note(int id) {
    total++;
    counts[id]++;
    if (id == trigger_id && --trigger_left == 0) {
        trigger_id = -1;
        if (trigger_action == 1) lost = 1;
        else synthetic_error = trigger_code;
    }
}

/* The real entry points and their counting wrappers. */
#define REAL_V(name, params, args) static void (GPU_GLAPI *real_##name) params;
#define REAL_R(ret, name, params, args) static ret (GPU_GLAPI *real_##name) params;
GPU_GL_COMMON(REAL_V, REAL_R)
GPU_GL_DESKTOP(REAL_V)
GPU_GL_ES(REAL_V)

#define COUNT_V(name, params, args) \
    static void GPU_GLAPI count_##name params { note(ID_##name); real_##name args; }
#define COUNT_R(ret, name, params, args) \
    static ret GPU_GLAPI count_##name params { note(ID_##name); return real_##name args; }
GPU_GL_COMMON(COUNT_V, COUNT_R)
GPU_GL_DESKTOP(COUNT_V)
GPU_GL_ES(COUNT_V)

/* Wrappers that can fail on request. */
#define GEN_SPECIAL(name) \
    static void GPU_GLAPI special_##name(int n, unsigned *names) { \
        if (zero_id == ID_##name) { \
            zero_id = -1; \
            for (int i = 0; i < n; i++) names[i] = 0; \
            return; \
        } \
        count_##name(n, names); \
    }
GEN_SPECIAL(GenTextures)
GEN_SPECIAL(GenBuffers)
GEN_SPECIAL(GenVertexArrays)
GEN_SPECIAL(GenFramebuffers)
GEN_SPECIAL(GenRenderbuffers)
GEN_SPECIAL(GenSamplers)

static unsigned GPU_GLAPI special_CreateProgram(void) {
    if (zero_id == ID_CreateProgram) { zero_id = -1; return 0; }
    return count_CreateProgram();
}

static unsigned GPU_GLAPI special_CreateShader(unsigned stage) {
    if (zero_id == ID_CreateShader) { zero_id = -1; return 0; }
    return count_CreateShader(stage);
}

static unsigned GPU_GLAPI special_CheckFramebufferStatus(unsigned t) {
    unsigned s = count_CheckFramebufferStatus(t);
    if (status_inject) { s = status_inject; status_inject = 0; }
    return s;
}

static void GPU_GLAPI special_BufferSubData(unsigned t, ptrdiff_t off, ptrdiff_t size, const void *data) {
    if (fail_id == ID_BufferSubData) { fail_id = -1; note(ID_BufferSubData); synthetic_error = fail_code; return; }
    count_BufferSubData(t, off, size, data);
}

static unsigned GPU_GLAPI special_GetError(void) {
    note(ID_GetError);
    if (synthetic_error) { unsigned e = synthetic_error; synthetic_error = 0; return e; }
    return real_GetError();
}

struct entry { const char *name; void *counted; void **real; };
#define ENTRY_V(name, params, args) { "gl" #name, (void *)count_##name, (void **)&real_##name },
#define ENTRY_R(ret, name, params, args) ENTRY_V(name, params, args)
static struct entry entries[] = {
    GPU_GL_COMMON(ENTRY_V, ENTRY_R)
    GPU_GL_DESKTOP(ENTRY_V)
    GPU_GL_ES(ENTRY_V)
};

static void install_specials(void) {
    entries[ID_GenTextures].counted = (void *)special_GenTextures;
    entries[ID_GenBuffers].counted = (void *)special_GenBuffers;
    entries[ID_GenVertexArrays].counted = (void *)special_GenVertexArrays;
    entries[ID_GenFramebuffers].counted = (void *)special_GenFramebuffers;
    entries[ID_GenRenderbuffers].counted = (void *)special_GenRenderbuffers;
    entries[ID_GenSamplers].counted = (void *)special_GenSamplers;
    entries[ID_CreateProgram].counted = (void *)special_CreateProgram;
    entries[ID_CreateShader].counted = (void *)special_CreateShader;
    entries[ID_CheckFramebufferStatus].counted = (void *)special_CheckFramebufferStatus;
    entries[ID_GetError].counted = (void *)special_GetError;
    entries[ID_BufferSubData].counted = (void *)special_BufferSubData;
}

static int find(const char *name) {
    for (int i = 0; i < ID_COUNT; i++)
        if (strcmp(entries[i].name, name) == 0) return i;
    return -1;
}

/* Host-only entry points (never counted). */
static unsigned char (GPU_GLAPI *IsEnabled)(unsigned);
static void (GPU_GLAPI *GetBooleanv)(unsigned, unsigned char *);
static void (GPU_GLAPI *GetIntegeri_v)(unsigned, unsigned, int *);
static void (GPU_GLAPI *GetSamplerParameteriv)(unsigned, unsigned, int *);

static unsigned host_buffer, host_vao, host_program, host_texture, host_sampler, host_fbo, host_color;

static void forget_host_objects(void) {
    host_buffer = host_vao = host_program = host_texture = host_sampler = host_fbo = host_color = 0;
}

void host_close(void) {
    if (ctx) {
        MakeCurrent(dpy, NULL, NULL, NULL);
        DestroySurface(dpy, surf);
        DestroyContext(dpy, ctx);
        ctx = NULL;
        surf = NULL;
    }
    forget_host_objects();
}

const char *host_open(int es, int width, int height) {
    if (!egl) {
        egl = dlopen("libEGL.so.1", RTLD_NOW | RTLD_LOCAL);
        if (!egl) return "no libEGL.so.1";
        EGLDisplay (*GetPlatformDisplay)(unsigned, void *, const long *) =
            (EGLDisplay (*)(unsigned, void *, const long *))dlsym(egl, "eglGetPlatformDisplay");
        unsigned (*Initialize)(EGLDisplay, int *, int *) = (unsigned (*)(EGLDisplay, int *, int *))dlsym(egl, "eglInitialize");
        GetProcAddress = (void *(*)(const char *))dlsym(egl, "eglGetProcAddress");
        MakeCurrent = (unsigned (*)(EGLDisplay, EGLSurface, EGLSurface, EGLContext))dlsym(egl, "eglMakeCurrent");
        DestroyContext = (unsigned (*)(EGLDisplay, EGLContext))dlsym(egl, "eglDestroyContext");
        DestroySurface = (unsigned (*)(EGLDisplay, EGLSurface))dlsym(egl, "eglDestroySurface");
        if (!GetPlatformDisplay || !Initialize || !GetProcAddress || !MakeCurrent) return "incomplete libEGL";
        dpy = GetPlatformDisplay(EGL_PLATFORM_SURFACELESS_MESA, NULL, NULL);
        int maj = 0, min = 0;
        if (!dpy || !Initialize(dpy, &maj, &min)) return "surfaceless EGL did not initialize";
        install_specials();
    }
    host_close();
    unsigned (*BindAPI)(unsigned) = (unsigned (*)(unsigned))dlsym(egl, "eglBindAPI");
    unsigned (*ChooseConfig)(EGLDisplay, const int *, EGLConfig *, int, int *) =
        (unsigned (*)(EGLDisplay, const int *, EGLConfig *, int, int *))dlsym(egl, "eglChooseConfig");
    EGLContext (*CreateContext)(EGLDisplay, EGLConfig, EGLContext, const int *) =
        (EGLContext (*)(EGLDisplay, EGLConfig, EGLContext, const int *))dlsym(egl, "eglCreateContext");
    EGLSurface (*CreatePbufferSurface)(EGLDisplay, EGLConfig, const int *) =
        (EGLSurface (*)(EGLDisplay, EGLConfig, const int *))dlsym(egl, "eglCreatePbufferSurface");
    BindAPI(es ? EGL_OPENGL_ES_API : EGL_OPENGL_API);
    /* Like cui_app's windows: RGBA8, no depth, no stencil. */
    int attrs[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, es ? EGL_OPENGL_ES3_BIT : EGL_OPENGL_BIT,
                    EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE };
    EGLConfig cfg;
    int n = 0;
    if (!ChooseConfig(dpy, attrs, &cfg, 1, &n) || n < 1) return "no EGL config";
    int core[] = { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 3, EGL_CONTEXT_OPENGL_PROFILE_MASK,
                   EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT, EGL_NONE };
    int es3[] = { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 0, EGL_NONE };
    ctx = CreateContext(dpy, cfg, NULL, es ? es3 : core);
    if (!ctx) return "no context";
    int pb[] = { EGL_WIDTH, width, EGL_HEIGHT, height, EGL_NONE };
    surf = CreatePbufferSurface(dpy, cfg, pb);
    if (!surf) return "no pbuffer";
    if (!MakeCurrent(dpy, surf, surf, ctx)) return "eglMakeCurrent failed";
    host_es = es;
    for (int i = 0; i < ID_COUNT; i++) *entries[i].real = GetProcAddress(entries[i].name);
    IsEnabled = (unsigned char (GPU_GLAPI *)(unsigned))GetProcAddress("glIsEnabled");
    GetBooleanv = (void (GPU_GLAPI *)(unsigned, unsigned char *))GetProcAddress("glGetBooleanv");
    GetIntegeri_v = (void (GPU_GLAPI *)(unsigned, unsigned, int *))GetProcAddress("glGetIntegeri_v");
    GetSamplerParameteriv = (void (GPU_GLAPI *)(unsigned, unsigned, int *))GetProcAddress("glGetSamplerParameteriv");
    host_clear_injections();
    lost = 0;
    return NULL;
}

const char *host_describe(void) {
    static char buf[512];
    snprintf(buf, sizeof buf, "%s | %s", (const char *)real_GetString(0x1F02), (const char *)real_GetString(0x1F01));
    return buf;
}

void *host_proc(const char *name) {
    int i = find(name);
    if (i < 0) return GetProcAddress(name);
    if (!*entries[i].real) return NULL;
    return entries[i].counted;
}

long long host_calls(void) { return total; }

long long host_count(const char *name) {
    int i = find(name);
    return i < 0 ? 0 : counts[i];
}

long long host_count_prefix(const char *prefix) {
    long long n = 0;
    size_t len = strlen(prefix);
    for (int i = 0; i < ID_COUNT; i++)
        if (strncmp(entries[i].name, prefix, len) == 0) n += counts[i];
    return n;
}

void host_inject_zero(const char *name) { zero_id = find(name); }
void host_inject_status(unsigned status) { status_inject = status; }

void host_inject_after(const char *name, int nth, int action, unsigned code) {
    trigger_id = find(name);
    trigger_left = nth;
    trigger_action = action;
    trigger_code = code;
}

void host_inject_fail(const char *name, unsigned code) {
    fail_id = find(name);
    fail_code = code;
}

void host_clear_injections(void) {
    zero_id = -1;
    fail_id = -1;
    status_inject = 0;
    trigger_id = -1;
    synthetic_error = 0;
}

int host_lost(void) { return lost; }
void host_set_lost(int l) { lost = l; }

void host_make_error(void) { real_Enable(0xFFFF); }
unsigned host_take_error(void) { return real_GetError(); }

static void make_host_objects(void) {
    if (host_buffer) return;
    real_GenBuffers(1, &host_buffer);
    real_BindBuffer(0x8F37 /* COPY_WRITE */, host_buffer);
    real_BufferData(0x8F37, 1 << 16, NULL, 0x88E4);
    real_BindBuffer(0x8F37, 0);
    real_GenVertexArrays(1, &host_vao);
    real_GenTextures(1, &host_texture);
    real_BindTexture(0x0DE1, host_texture);
    real_TexImage2D(0x0DE1, 0, 0x8058, 4, 4, 0, 0x1908, 0x1401, NULL);
    real_BindTexture(0x0DE1, 0);
    real_GenTextures(1, &host_color);
    real_BindTexture(0x0DE1, host_color);
    real_TexImage2D(0x0DE1, 0, 0x8058, 64, 64, 0, 0x1908, 0x1401, NULL);
    real_BindTexture(0x0DE1, 0);
    real_GenFramebuffers(1, &host_fbo);
    real_BindFramebuffer(0x8D40, host_fbo);
    real_FramebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, host_color, 0);
    real_BindFramebuffer(0x8D40, 0);
    real_GenSamplers(1, &host_sampler);
    real_SamplerParameteri(host_sampler, 0x2801, 0x2600);
    real_SamplerParameteri(host_sampler, 0x2800, 0x2600);
    const char *vs_core = "#version 330 core\nvoid main() { gl_Position = vec4(0.0); }\n";
    const char *fs_core = "#version 330 core\nout vec4 c;\nvoid main() { c = vec4(1.0); }\n";
    const char *vs_es = "#version 300 es\nvoid main() { gl_Position = vec4(0.0); }\n";
    const char *fs_es = "#version 300 es\nprecision mediump float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }\n";
    unsigned vs = real_CreateShader(0x8B31), fs = real_CreateShader(0x8B30);
    const char *v = host_es ? vs_es : vs_core, *f = host_es ? fs_es : fs_core;
    real_ShaderSource(vs, 1, &v, NULL);
    real_ShaderSource(fs, 1, &f, NULL);
    real_CompileShader(vs);
    real_CompileShader(fs);
    host_program = real_CreateProgram();
    real_AttachShader(host_program, vs);
    real_AttachShader(host_program, fs);
    real_LinkProgram(host_program);
    real_DeleteShader(vs);
    real_DeleteShader(fs);
}

void host_dirty(void) {
    make_host_objects();
    real_BindFramebuffer(0x8D40, host_fbo);
    real_Viewport(0, 0, 1, 1);
    real_Enable(0x0C11); real_Scissor(0, 0, 1, 1);                  /* scissor */
    real_Enable(0x0BE2); real_BlendFuncSeparate(0, 0, 0, 0);         /* blend ZERO, ZERO */
    real_BlendEquationSeparate(0x8007, 0x8007);                     /* MIN */
    real_Enable(0x0B71); real_DepthFunc(0x0200);                    /* depth test NEVER */
    real_Enable(0x0B44); real_CullFace(0x0408); real_FrontFace(0x0900); /* cull FRONT_AND_BACK, CW */
    real_Enable(0x0B90); real_StencilFunc(0x0200, 1, 0xFF);         /* stencil NEVER */
    real_Enable(0x8C89);                                            /* rasterizer discard */
    real_Enable(0x80A0);                                            /* sample coverage */
    real_Enable(0x809E);                                            /* alpha to coverage */
    real_Enable(0x8037);                                            /* polygon offset fill */
    real_ColorMask(0, 0, 0, 0);
    real_DepthMask(0);
    real_StencilMask(0);
    if (host_es) real_DepthRangef(0.5f, 0.5f); else real_DepthRange(0.5, 0.5);
    real_UseProgram(host_program);
    if (host_es) {                                                  /* the default vertex array's index buffer */
        real_BindVertexArray(0);
        real_BindBuffer(0x8893, host_buffer);
    }
    real_BindVertexArray(host_vao);
    real_BindBuffer(0x8892, host_buffer);                           /* ARRAY */
    real_BindBuffer(0x8A11, host_buffer);                           /* UNIFORM */
    real_BindBuffer(0x88EB, host_buffer);                           /* PIXEL_PACK */
    real_BindBuffer(0x88EC, host_buffer);                           /* PIXEL_UNPACK */
    real_BindBuffer(0x8F37, host_buffer);                           /* COPY_WRITE */
    for (unsigned slot = 0; slot < 8; slot++) real_BindBufferBase(0x8A11, slot, host_buffer);
    for (unsigned unit = 0; unit < 8; unit++) {
        real_ActiveTexture(0x84C0 + unit);
        real_BindTexture(0x0DE1, host_texture);
        real_BindSampler(unit, host_sampler);
    }
    real_ActiveTexture(0x84C0 + 5);
    real_PixelStorei(0x0CF5, 8); real_PixelStorei(0x0CF2, 7);         /* unpack alignment, row length */
    real_PixelStorei(0x0CF3, 3); real_PixelStorei(0x0CF4, 5);         /* unpack skips */
    real_PixelStorei(0x0D05, 8); real_PixelStorei(0x0D02, 7);         /* pack alignment, row length */
    real_PixelStorei(0x0D03, 3); real_PixelStorei(0x0D04, 5);         /* pack skips */
}

unsigned host_bind_framebuffer(int own) {
    make_host_objects();
    real_BindFramebuffer(0x8D40, own ? host_fbo : 0);
    return own ? host_fbo : 0;
}

static char report[4096];
static size_t report_len;

static void deviation(const char *what, int got, int want) {
    if (got == want) return;
    int n = snprintf(report + report_len, sizeof report - report_len, "%s=%d (want %d); ", what, got, want);
    if (n > 0 && report_len + (size_t)n < sizeof report) report_len += (size_t)n;
}

static int integer(unsigned pname) {
    int v = 0;
    real_GetIntegerv(pname, &v);
    return v;
}

const char *host_check_baseline(int units, int slots, unsigned framebuffer) {
    report_len = 0;
    report[0] = 0;
    deviation("DRAW_FRAMEBUFFER", integer(0x8CA6), (int)framebuffer);
    deviation("READ_FRAMEBUFFER", integer(0x8CAA), (int)framebuffer);
    static const struct { unsigned cap; const char *name; } caps[] = {
        { 0x0C11, "SCISSOR_TEST" }, { 0x0BE2, "BLEND" }, { 0x0B71, "DEPTH_TEST" }, { 0x0B44, "CULL_FACE" },
        { 0x0B90, "STENCIL_TEST" }, { 0x8C89, "RASTERIZER_DISCARD" }, { 0x80A0, "SAMPLE_COVERAGE" },
        { 0x809E, "SAMPLE_ALPHA_TO_COVERAGE" }, { 0x8037, "POLYGON_OFFSET_FILL" },
    };
    for (size_t i = 0; i < sizeof caps / sizeof caps[0]; i++) deviation(caps[i].name, IsEnabled(caps[i].cap), 0);
    unsigned char mask[4] = { 0, 0, 0, 0 };
    GetBooleanv(0x0C23, mask);
    deviation("COLOR_WRITEMASK.r", mask[0], 1);
    deviation("COLOR_WRITEMASK.g", mask[1], 1);
    deviation("COLOR_WRITEMASK.b", mask[2], 1);
    deviation("COLOR_WRITEMASK.a", mask[3], 1);
    unsigned char depth_mask = 0;
    GetBooleanv(0x0B72, &depth_mask);
    deviation("DEPTH_WRITEMASK", depth_mask, 1);
    deviation("STENCIL_WRITEMASK", integer(0x0B98) & 0xFF, 0xFF);
    deviation("CURRENT_PROGRAM", integer(0x8B8D), 0);
    deviation("VERTEX_ARRAY_BINDING", integer(0x85B5), 0);
    deviation("ARRAY_BUFFER_BINDING", integer(0x8894), 0);
    if (host_es) deviation("ELEMENT_ARRAY_BUFFER_BINDING", integer(0x8895), 0);
    deviation("UNIFORM_BUFFER_BINDING", integer(0x8A28), 0);
    deviation("PIXEL_PACK_BUFFER_BINDING", integer(0x88ED), 0);
    deviation("PIXEL_UNPACK_BUFFER_BINDING", integer(0x88EF), 0);
    deviation("UNPACK_ALIGNMENT", integer(0x0CF5), 1);
    deviation("UNPACK_ROW_LENGTH", integer(0x0CF2), 0);
    deviation("UNPACK_SKIP_ROWS", integer(0x0CF3), 0);
    deviation("UNPACK_SKIP_PIXELS", integer(0x0CF4), 0);
    deviation("PACK_ALIGNMENT", integer(0x0D05), 1);
    deviation("PACK_ROW_LENGTH", integer(0x0D02), 0);
    deviation("PACK_SKIP_ROWS", integer(0x0D03), 0);
    deviation("PACK_SKIP_PIXELS", integer(0x0D04), 0);
    deviation("ACTIVE_TEXTURE", integer(0x84E0) - 0x84C0, 0);
    for (int slot = 0; slot < slots; slot++) {
        int v = -1;
        GetIntegeri_v(0x8A28, (unsigned)slot, &v);
        char what[64];
        snprintf(what, sizeof what, "UNIFORM_BUFFER_BINDING[%d]", slot);
        deviation(what, v, 0);
    }
    for (int unit = 0; unit < units; unit++) {
        real_ActiveTexture(0x84C0 + (unsigned)unit);
        char what[64];
        snprintf(what, sizeof what, "TEXTURE_BINDING_2D[%d]", unit);
        deviation(what, integer(0x8069), 0);
        snprintf(what, sizeof what, "SAMPLER_BINDING[%d]", unit);
        deviation(what, integer(0x8919), 0);
    }
    real_ActiveTexture(0x84C0);
    return report;
}

unsigned host_pixel(int x, int y) {
    unsigned char px[4] = { 0, 0, 0, 0 };
    real_BindBuffer(0x88EB, 0);
    real_PixelStorei(0x0D05, 1);
    real_PixelStorei(0x0D02, 0);
    real_PixelStorei(0x0D03, 0);
    real_PixelStorei(0x0D04, 0);
    real_ReadPixels(x, y, 1, 1, 0x1908, 0x1401, px);
    return ((unsigned)px[0] << 24) | ((unsigned)px[1] << 16) | ((unsigned)px[2] << 8) | px[3];
}
