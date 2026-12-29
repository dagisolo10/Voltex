import type { CSSProperties } from "react";

/**
 * Shared tactile surface language matching the media player card:
 * warm off-white cards on a deep matte backdrop, dark #242424 convex pills,
 * raised white circular/pill controls with top highlights and soft depth shadows.
 */

export const RAISED_CARD_STYLE: CSSProperties = {
    boxShadow: "0 32px 64px -20px rgba(0,0,0,0.85), 0 14px 28px -10px rgba(0,0,0,0.6), 0 3px 8px rgba(0,0,0,0.35), inset 0 1.5px 0 rgba(255,255,255,1)",
};

export const DARK_PILL_STYLE: CSSProperties = {
    background: "linear-gradient(180deg, #303030 0%, #242424 55%, #1c1c1c 100%)",
    boxShadow: "0 12px 24px -8px rgba(0,0,0,0.55), 0 4px 10px -3px rgba(0,0,0,0.35), inset 0 1.5px 1px rgba(255,255,255,0.16), inset 0 -2px 4px rgba(0,0,0,0.5)",
};

export const RAISED_LIGHT_BTN_CLASS =
    "flex cursor-pointer items-center justify-center rounded-full bg-[linear-gradient(180deg,#ffffff_0%,#f0f0ec_100%)] text-[#2f2f2f] shadow-[0_6px_14px_-3px_rgba(0,0,0,0.3),0_2px_5px_rgba(0,0,0,0.14),inset_0_1.5px_0_#ffffff,inset_0_-1px_2px_rgba(0,0,0,0.06)] ring-1 ring-black/5 transition-all duration-150 select-none hover:-translate-y-[1px] hover:text-[#111111] hover:shadow-[0_10px_20px_-4px_rgba(0,0,0,0.35),0_4px_8px_rgba(0,0,0,0.16),inset_0_1.5px_0_#ffffff] active:translate-y-[0.5px] active:shadow-[0_2px_5px_rgba(0,0,0,0.22),inset_0_2px_4px_rgba(0,0,0,0.12)] disabled:cursor-default disabled:opacity-40 disabled:hover:translate-y-0 focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/70";

export const DARK_PILL_BTN_CLASS =
    "flex cursor-pointer items-center justify-center rounded-full text-[#f2f2f2] shadow-[0_12px_24px_-8px_rgba(0,0,0,0.6),0_4px_10px_-3px_rgba(0,0,0,0.4),inset_0_1.5px_1px_rgba(255,255,255,0.18),inset_0_-2px_4px_rgba(0,0,0,0.5)] transition-all duration-150 select-none hover:-translate-y-[1px] hover:text-white active:translate-y-[0.5px] disabled:cursor-default disabled:opacity-40 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/80";

export const DARK_PILL_BTN_STYLE: CSSProperties = {
    background: "linear-gradient(180deg, #303030 0%, #242424 55%, #1c1c1c 100%)",
};

export const ACCENT_BTN_CLASS =
    "flex cursor-pointer items-center justify-center rounded-full bg-[linear-gradient(180deg,#f56c3d_0%,#e5531f_100%)] text-white shadow-[0_8px_20px_-5px_rgba(235,95,47,0.55),0_3px_8px_rgba(0,0,0,0.25),inset_0_1.5px_0_rgba(255,255,255,0.32)] transition-all duration-150 select-none hover:-translate-y-[1px] hover:brightness-105 active:translate-y-[0.5px] disabled:cursor-default disabled:opacity-40 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/60";

export const RAISED_INPUT_CLASS =
    "w-full rounded-xl bg-white px-3.5 py-2.5 text-[13px] text-[#262626] shadow-[0_4px_10px_-3px_rgba(0,0,0,0.12),0_1px_3px_rgba(0,0,0,0.07),inset_0_1.5px_2px_rgba(0,0,0,0.05)] ring-1 ring-black/8 outline-none transition-shadow select-text placeholder:text-[#a3a39d] focus:ring-2 focus:ring-[#eb5f2f]/60";
