import { uiText } from "../i18n.tsx";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { cn } from "./cn.ts";
import { Dialog as Primitive } from "radix-ui";

interface Toast {
  id: number;
  text: string;
  bad: boolean;
}

const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => {});

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((text: string, bad = false) => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current, { id, text, bad }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 4200);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-100 flex flex-col items-center gap-2 px-4">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cn(
              "pointer-events-auto flex max-w-[min(32rem,100%)] items-start gap-2 rounded-lg border " +
                "bg-popover px-3.5 py-2.5 text-sm shadow-xl animate-in-fast",
              toast.bad && "border-destructive/40",
            )}
          >
            {toast.bad ? (
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
            ) : (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
            )}
            <span className="min-w-0 break-words whitespace-pre-wrap">{toast.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/** Wraps an async action with a toast on failure, so no error is swallowed. */
export function useAction() {
  const toast = useToast();
  return useCallback(
    async (action: () => Promise<unknown>, success?: string) => {
      try {
        await action();
        if (success) toast(success);
        return true;
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), true);
        return false;
      }
    },
    [toast],
  );
}

/**
 * `aside` is a slot rather than a feature: looking closer at a picture and asking
 * where it came from are the same impulse, so the panel belongs here, but this
 * file stays presentational and the screen supplies whatever does the asking.
 */
export const ImageComparisonContext = createContext<((source: string) => void) | null>(null);
export function Lightbox({
  src,
  onClose,
  aside,
  actions,
  onPrev,
  onNext,
}: {
  src: string;
  onClose: () => void;
  aside?: ReactNode;
  actions?: ReactNode;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [comparison, setComparison] = useState("");
  const [split, setSplit] = useState(50);
  const [sliderMode, setSliderMode] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  useEffect(() => {
    setComparison("");
    setZoomed(false);
    setSplit(50);
  }, [src]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft" && onPrev) onPrev();
      if (event.key === "ArrowRight" && onNext) onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPrev, onNext]);

  return (
    <Primitive.Root open onOpenChange={value => { if (!value) onClose(); }}><Primitive.Portal><Primitive.Content aria-describedby={undefined}
      className="fixed inset-0 z-100 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm animate-in-fast"
      onClick={onClose}
      onTouchStart={(event) => {
        if (event.touches.length === 1 && !zoomed) setTouchStartX(event.touches[0]!.clientX);
      }}
      onTouchEnd={(event) => {
        if (touchStartX === null || event.changedTouches.length !== 1 || zoomed) return;
        const delta = event.changedTouches[0]!.clientX - touchStartX;
        setTouchStartX(null);
        if (Math.abs(delta) < 48) return;
        if (delta > 0 && onPrev) onPrev();
        if (delta < 0 && onNext) onNext();
      }}
    >
      <Primitive.Title className="sr-only">{uiText("查看图片")}</Primitive.Title>
      {comparison && sliderMode ? (
        <div
          className="relative flex max-h-[78dvh] max-w-[92vw] flex-col items-center gap-3"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="relative max-h-[70dvh] overflow-hidden rounded-md shadow-2xl select-none">
            <img src={src} alt="" className="block max-h-[70dvh] max-w-[88vw] object-contain" />
            <img
              src={comparison}
              alt={uiText("参考图")}
              className="pointer-events-none absolute inset-0 size-full object-contain"
              style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow"
              style={{ left: `${split}%` }}
            />
            <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">
              {uiText("原图")}
            </span>
            <span className="pointer-events-none absolute top-2 right-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">
              {uiText("成品")}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={split}
            aria-label={uiText("对比滑块")}
            className="w-64 accent-primary"
            onChange={(event) => setSplit(Number(event.target.value))}
          />
        </div>
      ) : (
        <div className={comparison ? "grid max-h-[80dvh] w-full grid-cols-2 items-center gap-3" : "contents"} onClick={event => event.stopPropagation()}>
          {comparison ? <img src={comparison} alt={uiText("参考图")} className="max-h-[75dvh] w-full object-contain" /> : null}
          <img
            src={src}
            alt=""
            className={cn(
              "max-h-[calc(100dvh-9rem)] max-w-full rounded-md object-contain shadow-2xl transition-transform duration-150",
              zoomed ? "scale-150 cursor-zoom-out" : "cursor-zoom-in",
            )}
            onClick={(event) => {
              event.stopPropagation();
              setZoomed((v) => !v);
            }}
          />
        </div>
      )}
      {onPrev && !comparison ? (
        <button
          className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 px-3 py-2 text-lg text-white hover:bg-white/25"
          aria-label={uiText("上一张")}
          onClick={(event) => { event.stopPropagation(); onPrev(); }}
        >
          ‹
        </button>
      ) : null}
      {onNext && !comparison ? (
        <button
          className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 px-3 py-2 text-lg text-white hover:bg-white/25"
          aria-label={uiText("下一张")}
          onClick={(event) => { event.stopPropagation(); onNext(); }}
        >
          ›
        </button>
      ) : null}
      {actions ? <div className="absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] flex max-w-[calc(100%-2rem)] flex-wrap items-center justify-center gap-2 rounded-full border border-white/15 bg-neutral-900/90 p-2 text-white shadow-xl" onClick={event => event.stopPropagation()}>{actions}</div> : null}
      {aside && open ? (
        // Clicks inside are for the panel; the backdrop keeps closing the viewer.
        <div
          className="absolute inset-y-4 right-4 flex items-start justify-end overflow-hidden"
          onClick={(event) => event.stopPropagation()}
        >
          <ImageComparisonContext.Provider value={source => { setComparison(source); setOpen(false); }}>{aside}</ImageComparisonContext.Provider>
        </div>
      ) : null}
      <div className="absolute top-4 right-4 flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
        {comparison ? (
          <>
            <button className="rounded bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/20" onClick={() => setSliderMode((m) => !m)}>
              {sliderMode ? uiText("并排对比") : uiText("滑块对比")}
            </button>
            <button className="rounded bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/20" onClick={() => setComparison("")}>{uiText("结束对比")}</button>
          </>
        ) : null}
        {aside ? (
          <button
            className={cn(
              "rounded-md p-2 text-white transition-colors hover:bg-white/20",
              open ? "bg-white/25" : "bg-white/10",
            )}
            aria-label={uiText("来源与参数")}
            aria-pressed={open}
            onClick={() => setOpen((value) => !value)}
          >
            <Info className="size-5" />
          </button>
        ) : null}
        <button
          className="rounded-md bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
          aria-label={uiText("关闭")}
          onClick={onClose}
        >
          <X className="size-5" />
        </button>
      </div>
    </Primitive.Content></Primitive.Portal></Primitive.Root>
  );
}

/** Centred placeholder for an empty list, a loading screen or a dead end. */
export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground", className)}>
      {children}
    </div>
  );
}
