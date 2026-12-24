export function directIceServers(connectionMode, stunHost, stunPort) {
    const host = typeof stunHost === "string" ? stunHost.trim() : "";
    const address = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const iceServers = [];
    if (connectionMode !== "direct") {
        if (address) iceServers.push({ urls: `stun:${address}:${Number(stunPort) || 3478}` });
        iceServers.push({ urls: "stun:stun.l.google.com:19302" });
        iceServers.push({ urls: "stun:stun1.l.google.com:19302" });
    }
    return iceServers;
}
