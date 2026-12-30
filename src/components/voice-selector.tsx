import type { AppSettings, VoiceInfo } from "@/components/settings-dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KOKORO_VOICES } from "@/lib/kokoro-voices";
import { Heart } from "lucide-react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

function FavoriteHeartButton({ active, label, onToggle }: { active: boolean; label: string; onToggle: () => void }) {
    const stop = (e: MouseEvent | PointerEvent) => e.stopPropagation();
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
            e.preventDefault();
            onToggle();
        }
    };
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label={active ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
                        aria-pressed={active}
                        onPointerDown={stop}
                        onMouseDown={stop}
                        onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            onToggle();
                        }}
                        onKeyDown={onKeyDown}
                        className={`ml-auto flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/10 ${
                            active ? "text-[#eb5f2f]" : "text-[#85857f] hover:text-[#d8d8d2]"
                        }`}
                    >
                        <Heart size={13} strokeWidth={2} fill={active ? "currentColor" : "none"} className="size-3.5" />
                    </button>
                }
            />
            <TooltipContent side="left" sideOffset={6}>
                {active ? "Remove from favorites" : "Add to favorites"}
            </TooltipContent>
        </Tooltip>
    );
}

export function VoiceSelector({ settings, voices, onChange }: { settings: AppSettings; voices: VoiceInfo[]; onChange: (patch: Partial<AppSettings>) => void }) {
    const value = settings.speechEngine === "kokoro" ? `kokoro:${settings.kokoroSpeaker}` : `piper:${settings.modelPath}`;
    const favorites = new Set(settings.favoriteVoices ?? []);
    const labels: Record<string, string> = {};
    for (const voice of voices) labels[`piper:${voice.path}`] = `${voice.label} · Piper`;
    for (const [id, name] of KOKORO_VOICES.entries()) labels[`kokoro:${id}`] = `${name} · Kokoro`;

    const toggleFavorite = (id: string) => {
        const next = new Set(favorites);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        onChange({ favoriteVoices: Array.from(next) });
    };

    const renderItem = (id: string, label: string, engine: string, disabled = false) => {
        const fav = favorites.has(id);
        return (
            <SelectItem key={id} value={id} disabled={disabled} className="my-0.5 rounded-[10px] py-1.5 pr-3 pl-3">
                <span className="flex w-full min-w-0 items-center gap-2 pr-5">
                    <span className="truncate">
                        {label} <span className="text-[#8a8a85]">· {engine}</span>
                    </span>
                    <FavoriteHeartButton active={fav} label={label} onToggle={() => toggleFavorite(id)} />
                </span>
            </SelectItem>
        );
    };

    return (
        <Select
            value={value}
            onValueChange={(next) => {
                if (typeof next !== "string") return;
                if (next.startsWith("kokoro:")) onChange({ speechEngine: "kokoro", kokoroSpeaker: Number(next.slice(7)) });
                else if (next.startsWith("piper:")) onChange({ speechEngine: "piper", modelPath: next.slice(6) });
            }}
        >
            <SelectTrigger
                aria-label="Voice"
                className="h-9 w-full min-w-0 rounded-full border-white/10 bg-[linear-gradient(180deg,#353535_0%,#262626_100%)] px-3 text-sm text-[#f0f0ee] shadow-[0_8px_16px_-6px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.12),inset_0_-1px_2px_rgba(0,0,0,0.4)]"
            >
                <SelectValue className="min-w-0 truncate">
                    <span className="flex min-w-0 items-center gap-1.5">
                        {favorites.has(value) && <Heart fill="currentColor" className="size-3 shrink-0 text-[#eb5f2f]" />}
                        <span className="truncate">{labels[value] ?? "Piper voice"}</span>
                    </span>
                </SelectValue>
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} className="max-h-[min(22rem,var(--available-height))] w-72 p-1.5">
                {voices.length > 0 && (
                    <SelectGroup>
                        <SelectLabel className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-wider text-[#8a8a85] uppercase">Piper voices</SelectLabel>
                        {voices.map((voice) => renderItem(`piper:${voice.path}`, voice.label, "Piper", !voice.hasConfig))}
                    </SelectGroup>
                )}
                {voices.length > 0 && <SelectSeparator className="my-1.5 bg-white/[0.07]" />}
                <SelectGroup>
                    <SelectLabel className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-wider text-[#8a8a85] uppercase">Kokoro voices</SelectLabel>
                    {KOKORO_VOICES.map((name, id) => renderItem(`kokoro:${id}`, name, "Kokoro"))}
                </SelectGroup>
            </SelectContent>
        </Select>
    );
}
