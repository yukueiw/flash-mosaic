import { EFFECT_KEYS, type EffectParams } from './effects'
import { FRAGMENT, MAX_FACES, VERTEX } from './shader'

/** A face box in normalized image coordinates (0..1, origin top-left). */
export interface FaceBox {
  x: number
  y: number
  width: number
  height: number
}

const uniformName = (key: string) => 'u' + key[0].toUpperCase() + key.slice(1)

export class FlashRenderer {
  readonly canvas: HTMLCanvasElement
  private gl: WebGLRenderingContext
  private program: WebGLProgram
  private texture: WebGLTexture
  private uniforms = new Map<string, WebGLUniformLocation | null>()
  private faces: FaceBox[] = []

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false })
    if (!gl) throw new Error('這個瀏覽器不支援 WebGL')
    this.gl = gl
    this.program = this.link()
    this.texture = gl.createTexture()!

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(this.program, 'aPos')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  }

  get maxSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number
  }

  setImage(source: TexImageSource, width: number, height: number) {
    const gl = this.gl
    this.canvas.width = width
    this.canvas.height = height
    gl.viewport(0, 0, width, height)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  setFaces(faces: FaceBox[]) {
    this.faces = faces.slice(0, MAX_FACES)
  }

  render(params: EffectParams, strength: number) {
    const gl = this.gl
    gl.useProgram(this.program)

    const faceData = new Float32Array(MAX_FACES * 4)
    this.faces.forEach((f, i) => {
      // Grow the box a little so the light covers hair and chin.
      faceData.set([f.x + f.width / 2, f.y + f.height / 2, f.width * 0.62, f.height * 0.72], i * 4)
    })
    gl.uniform4fv(this.loc('uFaces'), faceData)
    gl.uniform1i(this.loc('uFaceCount'), this.faces.length)
    gl.uniform2f(this.loc('uSize'), this.canvas.width, this.canvas.height)
    gl.uniform1f(this.loc('uStrength'), strength)
    for (const key of EFFECT_KEYS) gl.uniform1f(this.loc(uniformName(key)), params[key])

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  toBlob(type = 'image/jpeg', quality = 0.95): Promise<Blob> {
    return new Promise((resolve, reject) =>
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('匯出失敗'))), type, quality),
    )
  }

  /** Frees the GPU context; browsers only allow a handful at once. */
  dispose() {
    this.gl.deleteTexture(this.texture)
    this.gl.deleteProgram(this.program)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private loc(name: string) {
    if (!this.uniforms.has(name)) {
      this.uniforms.set(name, this.gl.getUniformLocation(this.program, name))
    }
    return this.uniforms.get(name)!
  }

  private link(): WebGLProgram {
    const gl = this.gl
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const p = gl.createProgram()!
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FRAGMENT))
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    return p
  }
}
