import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type ReaderOption = { value: string; label: string };

export function ReaderSelect({
    value,
    options,
    label,
    onChange,
    portalContainer,
}: {
    value: string;
    label: string;
    options: ReaderOption[];
    onChange: (value: string) => void;
    portalContainer?: ShadowRoot | null;
}) {
    return (
        <Select
            value={value}
            onValueChange={(next) => {
                if (next !== null) onChange(next);
            }}
        >
            <SelectTrigger aria-label={label} className="reader-select">
                <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" portalContainer={portalContainer}>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        {option.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
