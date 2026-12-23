import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';

/* One switch for all motion: the system setting always wins, then the visitor's own pause button. */
const SLOT = 'veyth.motion';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const subs = new Set<() => void>();
let paused = false;
try { paused = localStorage.getItem(SLOT) === 'off'; } catch { /* storage blocked */ }
const apply = () => { document.documentElement.dataset.motion = paused || reduced.matches ? 'off' : 'on'; subs.forEach((f) => f()); };
reduced.addEventListener('change', apply);
apply();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useMotion = () => useSyncExternalStore(subscribe, () => !paused && !reduced.matches);

export function MotionToggle({ className = '' }: { className?: string }) {
  const on = useMotion();
  if (reduced.matches) return null;
  return (
    <button type="button" className={`motion-btn ${className}`} onClick={() => {
      paused = on;
      try { localStorage.setItem(SLOT, on ? 'off' : 'on'); } catch { /* storage blocked */ }
      apply();
    }}>{on ? <Pause aria-hidden /> : <Play aria-hidden />}{on ? 'Pause motion' : 'Play motion'}</button>
  );
}

/** True once the element has been on screen. Always true when motion is off, so nothing stays hidden. */
export function useSeen<T extends Element>(margin = '0px 0px -18% 0px') {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  const on = useMotion();
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: margin });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen, margin]);
  return [ref, seen || !on ? 'seen' : 'unseen'] as const;
}

/** A headline whose words rise into place one after another. */
export const Words = ({ children }: { children: string }) => children.split(' ').map((w, i) => (
  <span key={i}>{i > 0 && ' '}<span className="w"><span style={{ '--i': i } as CSSProperties}>{w}</span></span></span>
));

const VERT = `#version 300 es
in vec2 a; out vec2 v; void main(){ v = vec2(a.x, 1. - a.y); gl_Position = vec4(a * 2. - 1., 0., 1.); }`;
const FRAG = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D tex; uniform vec2 box, img, ptr; uniform float t, posY, push;
float h(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+1.), f.x), f.y); }
void main(){
  float s = max(box.x / img.x, box.y / img.y);          // object-fit: cover
  vec2 off = (box - img * s) * vec2(.5, posY);
  vec2 p = (v * box - off) / s;                          // position in the picture, in picture pixels
  float g = n(vec2(p.x * .0032 - t * .62, p.y * .0075 + t * .07)) * .72 + n(vec2(p.x * .011 - t * 1.25, p.y * .02)) * .28;
  g = smoothstep(.36, .8, g);
  vec2 q = (v * box - ptr) / 130.;
  g = min(1.4, g + push * exp(-dot(q, q)));              // the pointer parts the grass
  float blade = n(vec2(p.x * .17, p.y * .045));
  float flutter = sin(t * 5.5 + blade * 9. + p.x * .02);
  vec2 d = vec2(g * 8. + flutter * (.5 + g * 1.5), g * 2.6) * (.3 + blade * .9);
  vec4 c = texture(tex, (p - d) / img, -1.); // sharper level, so blades stay crisp
  c.rgb *= 1. + (g - .3) * .3;
  c.rgb += vec3(.05, .055, .015) * g * c.a;
  o = vec4(min(c.rgb, vec3(c.a)), c.a);
}`;

/** The hills, with wind moving through the grass. Without a real GPU, or with motion off, it is the plain picture. */
export function Meadow({ className, posY = 0, eager }: { className: string; posY?: number; eager?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const on = useMotion();
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    const picture = el.querySelector('img')!;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true });
    if (!gl) return;
    let raf = 0, visible = false, ready = false, dead = false, last = 0, clock = 0, push = 0;
    const ptr = [0, 0];
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn('Grass shader:', gl.getProgramInfoLog(prog)); return; }
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 2, 0, 0, 2]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const u = (k: string) => gl.getUniformLocation(prog, k);
    const U = { box: u('box'), img: u('img'), ptr: u('ptr'), t: u('t'), posY: u('posY'), push: u('push') };

    const size = () => {
      const r = Math.min(devicePixelRatio || 1, 1.5), w = el.clientWidth, h = el.clientHeight;
      canvas.width = Math.round(w * r); canvas.height = Math.round(h * r);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(U.box, w, h);
    };
    const frame = (now: number) => {
      raf = 0;
      if (dead || !visible || !ready) return;
      raf = requestAnimationFrame(frame);
      if (now - last < 30) return; // about 30 pictures a second is enough for grass
      clock += Math.min(.1, (now - last) / 1000); last = now;
      push *= .93;
      gl.uniform1f(U.t, clock); gl.uniform1f(U.push, push); gl.uniform2f(U.ptr, ptr[0]!, ptr[1]!);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      el.classList.add('live');
    };
    const wake = () => { if (!raf && visible && ready && !dead) raf = requestAnimationFrame(frame); };
    const move = (e: PointerEvent) => {
      if (!visible) return;
      const r = el.getBoundingClientRect();
      ptr[0] = e.clientX - r.left; ptr[1] = e.clientY - r.top;
      push = Math.min(1, push + Math.hypot(e.movementX, e.movementY) / 90);
    };
    const lost = () => { dead = true; el.classList.remove('live'); canvas.remove(); };
    const io = new IntersectionObserver(([e]) => { visible = e!.isIntersecting; wake(); });
    const ro = new ResizeObserver(size);
    void picture.decode().then(() => {
      if (dead) return;
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform2f(U.img, picture.naturalWidth, picture.naturalHeight); gl.uniform1f(U.posY, posY);
      ready = true; wake();
    }).catch(() => { /* the plain picture stays */ });
    el.append(canvas); size();
    io.observe(el); ro.observe(el);
    canvas.addEventListener('webglcontextlost', lost);
    addEventListener('pointermove', move, { passive: true });
    return () => {
      canvas.removeEventListener('webglcontextlost', lost); lost();
      cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); removeEventListener('pointermove', move);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [on, posY]);
  return <div className={`meadow ${className}`} ref={box} aria-hidden="true"><img src="/art/hills.webp" alt="" width={2380} height={800} fetchPriority={eager ? 'high' : undefined} loading={eager ? undefined : 'lazy'} style={{ objectPosition: `50% ${posY * 100}%` }} /></div>;
}
