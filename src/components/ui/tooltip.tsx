import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { cn } from "cn";

function TooltipProvider({ delay = 350, closeDelay = 80, ...props }: TooltipPrimitive.Provider.Props) {
    return <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} closeDelay={closeDelay} {...props} />;
}

function Tooltip({ disableHoverablePopup = true, ...props }: TooltipPrimitive.Root.Props) {
    return <TooltipPrimitive.Root data-slot="tooltip" disableHoverablePopup={disableHoverablePopup} {...props} />;
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
    return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
    children,
    className,
    side = "top",
    sideOffset = 9,
    alignOffset = 0,
    align = "center",
    ...props
}: TooltipPrimitive.Popup.Props & Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
    return (
        <TooltipPrimitive.Portal>
            <TooltipPrimitive.Positioner align={align} alignOffset={alignOffset} side={side} sideOffset={sideOffset} collisionPadding={12} className="isolate z-100">
                <TooltipPrimitive.Popup
                    data-slot="tooltip-content"
                    className={cn(
                        "pointer-events-none z-100 block w-fit max-w-56 rounded-xl bg-[linear-gradient(180deg,#2d2d2d_0%,#202020_100%)] px-2.5 py-1.5 text-center text-[11.5px] leading-[1.35] font-medium tracking-[0.01em] text-[#f3f3f1] select-none",
                        "shadow-[0_14px_30px_-8px_rgba(0,0,0,0.85),0_4px_10px_-4px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.12)] ring-1 ring-white/10",
                        "origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-ending-style:scale-95 data-ending-style:opacity-0 data-instant:transition-none data-starting-style:scale-95 data-starting-style:opacity-0",
                        "[&_kbd]:mx-1 [&_kbd]:inline-block [&_kbd]:rounded-md [&_kbd]:bg-white/10 [&_kbd]:px-1.5 [&_kbd]:py-0.5 [&_kbd]:align-baseline [&_kbd]:text-[10px] [&_kbd]:font-semibold [&_kbd]:text-[#ffb59d] [&_kbd]:ring-1 [&_kbd]:ring-white/10",
                        className,
                    )}
                    {...props}
                >
                    {children}
                    <TooltipPrimitive.Arrow className="pointer-events-none size-2.5 rotate-45 bg-[#252525] data-[side=bottom]:-top-1.25 data-[side=left]:-right-1.25 data-[side=right]:-left-1.25 data-[side=top]:-bottom-1.25" />
                </TooltipPrimitive.Popup>
            </TooltipPrimitive.Positioner>
        </TooltipPrimitive.Portal>
    );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
