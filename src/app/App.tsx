import { Button } from "@/components/ui/button";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export default function App() {
    const [greetMsg, setGreetMsg] = useState("");
    const [name, setName] = useState("");

    async function greet() {
        // Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
        setGreetMsg(await invoke("greet", { name }));
    }

    return (
        <div className="">
            {greetMsg}
            <Button onClick={greet}>Greet</Button>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
    );
}
