/* titan-gpu: the OpenGL 3.3 core / OpenGL ES 3.0 entry points the native backend calls.
 *
 * Private to the `gpu` provider (not installed). Every entry point is resolved at run time
 * through the loader the context's owner lends (cui_app's, SDL_GL_GetProcAddress,
 * eglGetProcAddress, ...): nothing here links libGL, libEGL or a window system. The table is
 * one struct of function pointers per device, called from Titan as `gl.Clear(mask)`; the C
 * helpers below wrap raw primitives only (out-parameters, pointer offsets, zero fill).
 *
 * The X-macro lists are the single inventory of what `gpu` calls: the struct, the loader and
 * the conformance suite's counting host (tests/egl_host) are all generated from them. */
#ifndef TITAN_GPU_GL_H
#define TITAN_GPU_GL_H

#include <stddef.h>

#if defined(_WIN32)
#  define GPU_GLAPI __stdcall
#else
#  define GPU_GLAPI
#endif

typedef void *(*gpu_gl_loader)(const char *name);

/* V(name, parameter list, argument list): returns void.
 * R(return type, name, parameter list, argument list). */
#define GPU_GL_COMMON(V, R) \
    V(Enable, (unsigned cap), (cap)) \
    V(Disable, (unsigned cap), (cap)) \
    V(BlendFuncSeparate, (unsigned sc, unsigned dc, unsigned sa, unsigned da), (sc, dc, sa, da)) \
    V(BlendEquationSeparate, (unsigned c, unsigned a), (c, a)) \
    V(DepthFunc, (unsigned f), (f)) \
    V(DepthMask, (unsigned char m), (m)) \
    V(CullFace, (unsigned m), (m)) \
    V(FrontFace, (unsigned m), (m)) \
    V(ColorMask, (unsigned char r, unsigned char g, unsigned char b, unsigned char a), (r, g, b, a)) \
    V(StencilFunc, (unsigned f, int ref, unsigned mask), (f, ref, mask)) \
    V(StencilOp, (unsigned sf, unsigned df, unsigned dp), (sf, df, dp)) \
    V(StencilMask, (unsigned m), (m)) \
    V(Viewport, (int x, int y, int w, int h), (x, y, w, h)) \
    V(Scissor, (int x, int y, int w, int h), (x, y, w, h)) \
    V(ClearColor, (float r, float g, float b, float a), (r, g, b, a)) \
    V(ClearStencil, (int s), (s)) \
    V(Clear, (unsigned mask), (mask)) \
    V(GenTextures, (int n, unsigned *names), (n, names)) \
    V(DeleteTextures, (int n, const unsigned *names), (n, names)) \
    V(BindTexture, (unsigned t, unsigned name), (t, name)) \
    V(TexParameteri, (unsigned t, unsigned p, int v), (t, p, v)) \
    V(TexImage2D, (unsigned t, int level, int ifmt, int w, int h, int border, unsigned fmt, unsigned type, \
                   const void *px), (t, level, ifmt, w, h, border, fmt, type, px)) \
    V(TexSubImage2D, (unsigned t, int level, int x, int y, int w, int h, unsigned fmt, unsigned type, \
                      const void *px), (t, level, x, y, w, h, fmt, type, px)) \
    V(PixelStorei, (unsigned p, int v), (p, v)) \
    V(ActiveTexture, (unsigned unit), (unit)) \
    V(GenSamplers, (int n, unsigned *names), (n, names)) \
    V(DeleteSamplers, (int n, const unsigned *names), (n, names)) \
    V(BindSampler, (unsigned unit, unsigned name), (unit, name)) \
    V(SamplerParameteri, (unsigned s, unsigned p, int v), (s, p, v)) \
    V(GenBuffers, (int n, unsigned *names), (n, names)) \
    V(DeleteBuffers, (int n, const unsigned *names), (n, names)) \
    V(BindBuffer, (unsigned t, unsigned name), (t, name)) \
    V(BufferData, (unsigned t, ptrdiff_t size, const void *data, unsigned usage), (t, size, data, usage)) \
    V(BufferSubData, (unsigned t, ptrdiff_t off, ptrdiff_t size, const void *data), (t, off, size, data)) \
    V(BindBufferBase, (unsigned t, unsigned index, unsigned name), (t, index, name)) \
    V(BindBufferRange, (unsigned t, unsigned index, unsigned name, ptrdiff_t off, ptrdiff_t size), \
      (t, index, name, off, size)) \
    V(GenVertexArrays, (int n, unsigned *names), (n, names)) \
    V(DeleteVertexArrays, (int n, const unsigned *names), (n, names)) \
    V(BindVertexArray, (unsigned name), (name)) \
    V(EnableVertexAttribArray, (unsigned i), (i)) \
    V(VertexAttribPointer, (unsigned i, int size, unsigned type, unsigned char norm, int stride, const void *p), \
      (i, size, type, norm, stride, p)) \
    V(VertexAttribDivisor, (unsigned i, unsigned d), (i, d)) \
    R(unsigned, CreateShader, (unsigned stage), (stage)) \
    V(ShaderSource, (unsigned s, int n, const char *const *text, const int *len), (s, n, text, len)) \
    V(CompileShader, (unsigned s), (s)) \
    V(GetShaderiv, (unsigned s, unsigned p, int *v), (s, p, v)) \
    V(GetShaderInfoLog, (unsigned s, int cap, int *len, char *buf), (s, cap, len, buf)) \
    V(DeleteShader, (unsigned s), (s)) \
    R(unsigned, CreateProgram, (void), ()) \
    V(AttachShader, (unsigned p, unsigned s), (p, s)) \
    V(DetachShader, (unsigned p, unsigned s), (p, s)) \
    V(BindAttribLocation, (unsigned p, unsigned i, const char *name), (p, i, name)) \
    V(LinkProgram, (unsigned p), (p)) \
    V(GetProgramiv, (unsigned p, unsigned pn, int *v), (p, pn, v)) \
    V(GetProgramInfoLog, (unsigned p, int cap, int *len, char *buf), (p, cap, len, buf)) \
    V(DeleteProgram, (unsigned p), (p)) \
    V(UseProgram, (unsigned p), (p)) \
    R(int, GetUniformLocation, (unsigned p, const char *name), (p, name)) \
    V(Uniform1i, (int loc, int v), (loc, v)) \
    V(UniformBlockBinding, (unsigned p, unsigned block, unsigned slot), (p, block, slot)) \
    V(GetActiveAttrib, (unsigned p, unsigned i, int cap, int *len, int *size, unsigned *type, char *name), \
      (p, i, cap, len, size, type, name)) \
    V(GetActiveUniform, (unsigned p, unsigned i, int cap, int *len, int *size, unsigned *type, char *name), \
      (p, i, cap, len, size, type, name)) \
    V(GetActiveUniformsiv, (unsigned p, int n, const unsigned *idx, unsigned pn, int *v), (p, n, idx, pn, v)) \
    V(GetActiveUniformBlockiv, (unsigned p, unsigned b, unsigned pn, int *v), (p, b, pn, v)) \
    V(GetActiveUniformBlockName, (unsigned p, unsigned b, int cap, int *len, char *name), (p, b, cap, len, name)) \
    V(GenFramebuffers, (int n, unsigned *names), (n, names)) \
    V(DeleteFramebuffers, (int n, const unsigned *names), (n, names)) \
    V(BindFramebuffer, (unsigned t, unsigned name), (t, name)) \
    V(FramebufferTexture2D, (unsigned t, unsigned att, unsigned tt, unsigned tex, int level), (t, att, tt, tex, level)) \
    V(FramebufferRenderbuffer, (unsigned t, unsigned att, unsigned rt, unsigned rb), (t, att, rt, rb)) \
    R(unsigned, CheckFramebufferStatus, (unsigned t), (t)) \
    V(GenRenderbuffers, (int n, unsigned *names), (n, names)) \
    V(DeleteRenderbuffers, (int n, const unsigned *names), (n, names)) \
    V(BindRenderbuffer, (unsigned t, unsigned name), (t, name)) \
    V(RenderbufferStorage, (unsigned t, unsigned fmt, int w, int h), (t, fmt, w, h)) \
    V(DrawArrays, (unsigned mode, int first, int count), (mode, first, count)) \
    V(DrawElements, (unsigned mode, int count, unsigned type, const void *off), (mode, count, type, off)) \
    V(DrawArraysInstanced, (unsigned mode, int first, int count, int n), (mode, first, count, n)) \
    V(DrawElementsInstanced, (unsigned mode, int count, unsigned type, const void *off, int n), \
      (mode, count, type, off, n)) \
    R(const unsigned char *, GetString, (unsigned name), (name)) \
    R(unsigned, GetError, (void), ()) \
    V(GetIntegerv, (unsigned p, int *v), (p, v)) \
    V(ReadPixels, (int x, int y, int w, int h, unsigned fmt, unsigned type, void *px), (x, y, w, h, fmt, type, px))

/* Only in desktop OpenGL 3.3 (double precision). */
#define GPU_GL_DESKTOP(V) \
    V(ClearDepth, (double d), (d)) \
    V(DepthRange, (double n, double f), (n, f))

/* Only in OpenGL ES 3.0 (single precision). */
#define GPU_GL_ES(V) \
    V(ClearDepthf, (float d), (d)) \
    V(DepthRangef, (float n, float f), (n, f))

#define GPU_GL_FIELD_V(name, params, args) void (GPU_GLAPI *name) params;
#define GPU_GL_FIELD_R(ret, name, params, args) ret (GPU_GLAPI *name) params;

typedef struct gpu_gl {
    GPU_GL_COMMON(GPU_GL_FIELD_V, GPU_GL_FIELD_R)
    GPU_GL_DESKTOP(GPU_GL_FIELD_V)
    GPU_GL_ES(GPU_GL_FIELD_V)
    /* Filled by gpu_gl_load from GL_VERSION: 1 for OpenGL ES, and the version numbers. */
    int es;
    int major;
    int minor;
} gpu_gl;

/* Fills `gl` from `loader`: GL_VERSION first (dialect and version), then every common entry
 * point and the ones of that dialect. Returns NULL, or the name of the first entry point
 * the loader does not provide. */
const char *gpu_gl_load(gpu_gl *gl, gpu_gl_loader loader);

/* glGetString, "" for NULL. */
const char *gpu_gl_string(const gpu_gl *gl, unsigned name);
/* glGetIntegerv for one value. */
int gpu_gl_integer(const gpu_gl *gl, unsigned pname);

/* Object kinds of gpu_gl_gen / gpu_gl_delete. */
enum {
    GPU_GL_TEXTURE = 0,
    GPU_GL_BUFFER = 1,
    GPU_GL_VERTEX_ARRAY = 2,
    GPU_GL_FRAMEBUFFER = 3,
    GPU_GL_RENDERBUFFER = 4,
    GPU_GL_SAMPLER = 5,
    GPU_GL_PROGRAM = 6,
    GPU_GL_SHADER = 7
};

/* One new object name of `kind` (programs: glCreateProgram); 0 when none was made. Shaders
 * are made with glCreateShader directly (they need a stage). */
unsigned gpu_gl_gen(const gpu_gl *gl, int kind);
/* Deletes one object; 0 is ignored. */
void gpu_gl_delete(const gpu_gl *gl, int kind, unsigned name);

/* glShaderSource with one counted string. */
void gpu_gl_source(const gpu_gl *gl, unsigned shader, const char *text, int length);
/* glGetShaderiv / glGetProgramiv for one value. */
int gpu_gl_shader_int(const gpu_gl *gl, unsigned shader, unsigned pname);
int gpu_gl_program_int(const gpu_gl *gl, unsigned program, unsigned pname);
/* The info log of a shader (program = 0) or program (program = 1) into buf[cap]
 * (NUL-terminated); returns the number of characters written. */
int gpu_gl_info_log(const gpu_gl *gl, int program, unsigned name, char *buf, int cap);

/* Active attribute / uniform `index` of `program`: its name into name[cap] (NUL-terminated);
 * info[0] = type, info[1] = array size, and for uniforms info[2] = its block index (-1 in
 * the default block). */
void gpu_gl_active_attrib(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap, int *info);
void gpu_gl_active_uniform(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap, int *info);
/* Uniform block `index` of `program`: its name into name[cap]; returns its data size. */
int gpu_gl_uniform_block(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap);

/* glVertexAttribPointer with a byte offset into the bound array buffer. */
void gpu_gl_attrib(const gpu_gl *gl, unsigned index, int size, unsigned type, int normalized, int stride,
                   ptrdiff_t offset);
/* glDrawElements(Instanced) of 32-bit indices starting `offset` bytes into the bound element
 * buffer (instanced when instances != 1). */
void gpu_gl_draw_elements(const gpu_gl *gl, unsigned mode, int count, ptrdiff_t offset, int instances);
/* glDrawArrays(Instanced) (instanced when instances != 1). */
void gpu_gl_draw_arrays(const gpu_gl *gl, unsigned mode, int first, int count, int instances);
/* Fills `size` bytes of the buffer bound to `target` with zeros, from a static block. */
void gpu_gl_buffer_zero(const gpu_gl *gl, unsigned target, ptrdiff_t size);
/* Reverses the order of `rows` rows of `row_bytes` bytes each, in place. */
void gpu_gl_flip_rows(unsigned char *pixels, int row_bytes, int rows);

#endif
