/* titan-gpu: run-time OpenGL loader and raw helpers (see gl.h). */
#include "gpu/gl.h"

#include <string.h>

static const char *load_one(void **slot, gpu_gl_loader loader, const char *name, const char *missing) {
    *slot = loader(name);
    if (!*slot && !missing) return name;
    return missing;
}

#define GPU_GL_LOAD_V(name, params, args) missing = load_one((void **)&gl->name, loader, "gl" #name, missing);
#define GPU_GL_LOAD_R(ret, name, params, args) GPU_GL_LOAD_V(name, params, args)

static void parse_version(gpu_gl *gl, const char *v) {
    gl->es = 0;
    gl->major = 0;
    gl->minor = 0;
    if (!v) return;
    if (strncmp(v, "OpenGL ES", 9) == 0) {
        gl->es = 1;
        v += 9;
    }
    while (*v && (*v < '0' || *v > '9')) v++;
    while (*v >= '0' && *v <= '9') gl->major = gl->major * 10 + (*v++ - '0');
    if (*v == '.') {
        v++;
        while (*v >= '0' && *v <= '9') gl->minor = gl->minor * 10 + (*v++ - '0');
    }
}

const char *gpu_gl_load(gpu_gl *gl, gpu_gl_loader loader) {
    const char *missing = NULL;
    memset(gl, 0, sizeof *gl);
    if (!loader) return "a loader";
    missing = load_one((void **)&gl->GetString, loader, "glGetString", missing);
    if (missing) return missing;
    parse_version(gl, (const char *)gl->GetString(0x1F02 /* GL_VERSION */));
    GPU_GL_COMMON(GPU_GL_LOAD_V, GPU_GL_LOAD_R)
    if (gl->es) {
        GPU_GL_ES(GPU_GL_LOAD_V)
    } else {
        GPU_GL_DESKTOP(GPU_GL_LOAD_V)
    }
    return missing;
}

const char *gpu_gl_string(const gpu_gl *gl, unsigned name) {
    const unsigned char *s = gl->GetString(name);
    return s ? (const char *)s : "";
}

int gpu_gl_integer(const gpu_gl *gl, unsigned pname) {
    int v = 0;
    gl->GetIntegerv(pname, &v);
    return v;
}

unsigned gpu_gl_gen(const gpu_gl *gl, int kind) {
    unsigned name = 0;
    switch (kind) {
    case GPU_GL_TEXTURE: gl->GenTextures(1, &name); break;
    case GPU_GL_BUFFER: gl->GenBuffers(1, &name); break;
    case GPU_GL_VERTEX_ARRAY: gl->GenVertexArrays(1, &name); break;
    case GPU_GL_FRAMEBUFFER: gl->GenFramebuffers(1, &name); break;
    case GPU_GL_RENDERBUFFER: gl->GenRenderbuffers(1, &name); break;
    case GPU_GL_SAMPLER: gl->GenSamplers(1, &name); break;
    case GPU_GL_PROGRAM: name = gl->CreateProgram(); break;
    default: break;
    }
    return name;
}

void gpu_gl_delete(const gpu_gl *gl, int kind, unsigned name) {
    if (!name) return;
    switch (kind) {
    case GPU_GL_TEXTURE: gl->DeleteTextures(1, &name); break;
    case GPU_GL_BUFFER: gl->DeleteBuffers(1, &name); break;
    case GPU_GL_VERTEX_ARRAY: gl->DeleteVertexArrays(1, &name); break;
    case GPU_GL_FRAMEBUFFER: gl->DeleteFramebuffers(1, &name); break;
    case GPU_GL_RENDERBUFFER: gl->DeleteRenderbuffers(1, &name); break;
    case GPU_GL_SAMPLER: gl->DeleteSamplers(1, &name); break;
    case GPU_GL_PROGRAM: gl->DeleteProgram(name); break;
    case GPU_GL_SHADER: gl->DeleteShader(name); break;
    default: break;
    }
}

void gpu_gl_source(const gpu_gl *gl, unsigned shader, const char *text, int length) {
    gl->ShaderSource(shader, 1, &text, &length);
}

int gpu_gl_shader_int(const gpu_gl *gl, unsigned shader, unsigned pname) {
    int v = 0;
    gl->GetShaderiv(shader, pname, &v);
    return v;
}

int gpu_gl_program_int(const gpu_gl *gl, unsigned program, unsigned pname) {
    int v = 0;
    gl->GetProgramiv(program, pname, &v);
    return v;
}

int gpu_gl_info_log(const gpu_gl *gl, int program, unsigned name, char *buf, int cap) {
    int n = 0;
    if (cap <= 0) return 0;
    buf[0] = 0;
    if (program) gl->GetProgramInfoLog(name, cap, &n, buf);
    else gl->GetShaderInfoLog(name, cap, &n, buf);
    if (n < 0) n = 0;
    if (n >= cap) n = cap - 1;
    buf[n] = 0;
    return n;
}

void gpu_gl_active_attrib(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap, int *info) {
    int len = 0, size = 0;
    unsigned type = 0;
    if (cap <= 0) return;
    name[0] = 0;
    gl->GetActiveAttrib(program, index, cap, &len, &size, &type, name);
    name[cap - 1] = 0;
    info[0] = (int)type;
    info[1] = size;
}

void gpu_gl_active_uniform(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap, int *info) {
    int len = 0, size = 0, block = -1;
    unsigned type = 0;
    if (cap <= 0) return;
    name[0] = 0;
    gl->GetActiveUniform(program, index, cap, &len, &size, &type, name);
    name[cap - 1] = 0;
    gl->GetActiveUniformsiv(program, 1, &index, 0x8A3A /* GL_UNIFORM_BLOCK_INDEX */, &block);
    info[0] = (int)type;
    info[1] = size;
    info[2] = block;
}

int gpu_gl_uniform_block(const gpu_gl *gl, unsigned program, unsigned index, char *name, int cap) {
    int len = 0, size = 0;
    if (cap <= 0) return 0;
    name[0] = 0;
    gl->GetActiveUniformBlockName(program, index, cap, &len, name);
    name[cap - 1] = 0;
    gl->GetActiveUniformBlockiv(program, index, 0x8A40 /* GL_UNIFORM_BLOCK_DATA_SIZE */, &size);
    return size;
}

void gpu_gl_attrib(const gpu_gl *gl, unsigned index, int size, unsigned type, int normalized, int stride,
                   ptrdiff_t offset) {
    gl->VertexAttribPointer(index, size, type, (unsigned char)(normalized != 0), stride, (const void *)offset);
}

void gpu_gl_draw_elements(const gpu_gl *gl, unsigned mode, int count, ptrdiff_t offset, int instances) {
    if (instances != 1) gl->DrawElementsInstanced(mode, count, 0x1405 /* GL_UNSIGNED_INT */, (const void *)offset,
                                                  instances);
    else gl->DrawElements(mode, count, 0x1405 /* GL_UNSIGNED_INT */, (const void *)offset);
}

void gpu_gl_draw_arrays(const gpu_gl *gl, unsigned mode, int first, int count, int instances) {
    if (instances != 1) gl->DrawArraysInstanced(mode, first, count, instances);
    else gl->DrawArrays(mode, first, count);
}

void gpu_gl_buffer_zero(const gpu_gl *gl, unsigned target, ptrdiff_t size) {
    static const unsigned char zeros[65536];
    ptrdiff_t off = 0;
    while (off < size) {
        ptrdiff_t n = size - off;
        if (n > (ptrdiff_t)sizeof zeros) n = (ptrdiff_t)sizeof zeros;
        gl->BufferSubData(target, off, n, zeros);
        off += n;
    }
}

void gpu_gl_flip_rows(unsigned char *pixels, int row_bytes, int rows) {
    unsigned char tmp[256];
    for (int y = 0; y < rows / 2; y++) {
        unsigned char *a = pixels + (size_t)y * (size_t)row_bytes;
        unsigned char *b = pixels + (size_t)(rows - 1 - y) * (size_t)row_bytes;
        int left = row_bytes;
        while (left > 0) {
            int n = left > (int)sizeof tmp ? (int)sizeof tmp : left;
            memcpy(tmp, a, (size_t)n);
            memcpy(a, b, (size_t)n);
            memcpy(b, tmp, (size_t)n);
            a += n;
            b += n;
            left -= n;
        }
    }
}
