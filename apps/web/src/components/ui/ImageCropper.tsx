import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react';

/** Crop as fractions: `left` of the image width, `top` of the image height, `size` of the shorter side. */
export interface ImageCrop {
  left: number;
  top: number;
  size: number;
}

export interface ImageCropperProps {
  src: string;
  /** Natural size of the image, so the frame never depends on the load event (no layout shift). */
  naturalWidth: number;
  naturalHeight: number;
  /** Accessible name of the whole cropper group. */
  label: string;
  /** Alternative text of the preview image (empty = decorative, the sliders carry the meaning). */
  imageAlt?: string;
  zoomLabel: string;
  horizontalLabel: string;
  verticalLabel: string;
  /** Optional spoken value, e.g. "120 %" (caller-translated). */
  formatZoom?: (percent: number) => string;
  formatPosition?: (percent: number) => string;
  /** Called with the current crop on mount and on every change. */
  onChange: (crop: ImageCrop) => void;
  /** Initial crop (default: centred, whole shorter side). */
  initialCrop?: ImageCrop;
  className?: string;
}

const MAX_ZOOM = 4;
const STEP = 0.01;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Crop geometry for a zoom (>= 1) and a position (0..1 over the movable range). */
export function cropFrom(w: number, h: number, zoom: number, px: number, py: number): ImageCrop {
  const short = Math.min(w, h);
  const size = 1 / zoom;
  const sideW = (size * short) / w;
  const sideH = (size * short) / h;
  return { left: px * (1 - sideW), top: py * (1 - sideH), size };
}

/**
 * ImageCropper [T007] [FR-056] [NFR-022] (plan D7): square frame over an image. Pointer drag and
 * two-finger pinch for touch and mouse; native range inputs (zoom, horizontal, vertical position)
 * for keyboard and screen readers. Geometry reaches the CSS through custom properties set with the
 * CSSOM (no `style` attribute, no injected `<style>`), and nothing animates.
 */
export function ImageCropper({
  src,
  naturalWidth: w,
  naturalHeight: h,
  label,
  imageAlt = '',
  zoomLabel,
  horizontalLabel,
  verticalLabel,
  formatZoom,
  formatPosition,
  onChange,
  initialCrop,
  className,
}: ImageCropperProps): ReactElement {
  const auto = useId();
  const short = Math.min(w, h);
  const initial = (() => {
    const zoom = initialCrop ? clamp(1 / initialCrop.size, 1, MAX_ZOOM) : 1;
    const sideW = short / zoom / w;
    const sideH = short / zoom / h;
    const rangeX = 1 - sideW;
    const rangeY = 1 - sideH;
    return {
      zoom,
      px: initialCrop && rangeX > 0 ? clamp(initialCrop.left / rangeX, 0, 1) : 0.5,
      py: initialCrop && rangeY > 0 ? clamp(initialCrop.top / rangeY, 0, 1) : 0.5,
    };
  })();
  const [zoom, setZoom] = useState(initial.zoom);
  const [px, setPx] = useState(initial.px);
  const [py, setPy] = useState(initial.py);
  const frame = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);

  const crop = cropFrom(w, h, zoom, px, py);

  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    onChangeRef.current(cropFrom(w, h, zoom, px, py));
  }, [w, h, zoom, px, py]);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const sidePx = crop.size * short;
    el.style.setProperty('--crop-iw', String((w / sidePx) * 100));
    el.style.setProperty('--crop-ih', String((h / sidePx) * 100));
    el.style.setProperty('--crop-x', String(((crop.left * w) / sidePx) * -100));
    el.style.setProperty('--crop-y', String(((crop.top * h) / sidePx) * -100));
  }, [crop.left, crop.top, crop.size, w, h, short]);

  function rangeOf(z: number): { x: number; y: number } {
    return { x: 1 - short / z / w, y: 1 - short / z / h };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>): void {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch.current = null;
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>): void {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current !== null && pinch.current > 0 && dist > 0) {
        setZoom((z) => clamp(z * (dist / pinch.current!), 1, MAX_ZOOM));
      }
      pinch.current = dist;
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    const frameSize = box.width;
    if (frameSize <= 0) return;
    const sidePx = short / zoom;
    const range = rangeOf(zoom);
    // Moving the image by dx frame pixels shifts the crop by dx / frame * side image pixels.
    if (range.x > 0) {
      const dLeft = (-(e.clientX - prev.x) / frameSize) * (sidePx / w);
      setPx((v) => clamp(v + dLeft / range.x, 0, 1));
    }
    if (range.y > 0) {
      const dTop = (-(e.clientY - prev.y) / frameSize) * (sidePx / h);
      setPy((v) => clamp(v + dTop / range.y, 0, 1));
    }
  }

  function onPointerEnd(e: ReactPointerEvent<HTMLDivElement>): void {
    pointers.current.delete(e.pointerId);
    pinch.current = null;
  }

  const zoomPercent = Math.round(zoom * 100);
  const range = rangeOf(zoom);
  const xPercent = Math.round(px * 100);
  const yPercent = Math.round(py * 100);

  return (
    <div
      role="group"
      aria-label={label}
      className={['ui-cropper', className].filter(Boolean).join(' ')}
    >
      <div
        ref={frame}
        className="ui-cropper__frame"
        data-testid="image-cropper-frame"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <img
          className="ui-cropper__image"
          src={src}
          alt={imageAlt}
          width={w}
          height={h}
          draggable={false}
        />
      </div>
      <div className="ui-cropper__controls">
        <label htmlFor={`${auto}-zoom`} className="ui-field__label">
          {zoomLabel}
        </label>
        <input
          id={`${auto}-zoom`}
          type="range"
          className="ui-cropper__range"
          min={100}
          max={MAX_ZOOM * 100}
          step={STEP * 100}
          value={zoomPercent}
          aria-valuetext={formatZoom?.(zoomPercent)}
          onChange={(e) => setZoom(clamp(Number(e.target.value) / 100, 1, MAX_ZOOM))}
        />
        <label htmlFor={`${auto}-x`} className="ui-field__label">
          {horizontalLabel}
        </label>
        <input
          id={`${auto}-x`}
          type="range"
          className="ui-cropper__range"
          min={0}
          max={100}
          step={1}
          value={xPercent}
          disabled={range.x <= 0}
          aria-valuetext={formatPosition?.(xPercent)}
          onChange={(e) => setPx(clamp(Number(e.target.value) / 100, 0, 1))}
        />
        <label htmlFor={`${auto}-y`} className="ui-field__label">
          {verticalLabel}
        </label>
        <input
          id={`${auto}-y`}
          type="range"
          className="ui-cropper__range"
          min={0}
          max={100}
          step={1}
          value={yPercent}
          disabled={range.y <= 0}
          aria-valuetext={formatPosition?.(yPercent)}
          onChange={(e) => setPy(clamp(Number(e.target.value) / 100, 0, 1))}
        />
      </div>
    </div>
  );
}
