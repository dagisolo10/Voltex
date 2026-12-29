import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { KOKORO_VOICES } from "@/lib/kokoro-voices";
import type { AppSettings, VoiceInfo } from "@/components/settings-dialog";

export function VoiceSelector({ settings, voices, onChange }: { settings: AppSettings; voices: VoiceInfo[]; onChange: (patch: Partial<AppSettings>) => void }) {
    const value = settings.speechEngine === "kokoro" ? `kokoro:${settings.kokoroSpeaker}` : `piper:${settings.modelPath}`;
    const labels: Record<string, string> = {};
    for (const voice of voices) labels[`piper:${voice.path}`] = `${voice.label} · Piper`;
    for (const [id, name] of KOKORO_VOICES.entries()) labels[`kokoro:${id}`] = `${name} · Kokoro`;
    return (
        <Select
            value={value}
            onValueChange={(next) => {
                if (typeof next !== "string") return;
                if (next.startsWith("kokoro:")) onChange({ speechEngine: "kokoro", kokoroSpeaker: Number(next.slice(7)) });
                else if (next.startsWith("piper:")) onChange({ speechEngine: "piper", modelPath: next.slice(6) });
            }}
        >
            <SelectTrigger aria-label="Voice" className="h-9 w-full min-w-0 rounded-full px-3 text-sm">
                <SelectValue className="min-w-0 truncate">{labels[value] ?? "Piper voice"}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} className="max-h-[min(20rem,var(--available-height))]">
                {voices.map((voice) => (
                    <SelectItem key={voice.path} value={`piper:${voice.path}`} disabled={!voice.hasConfig}>
                        {voice.label} · Piper
                    </SelectItem>
                ))}
                {KOKORO_VOICES.map((name, id) => (
                    <SelectItem key={id} value={`kokoro:${id}`}>
                        {name} · Kokoro
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
