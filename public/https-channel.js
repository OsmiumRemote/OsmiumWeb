import { WEB_CLIENT_VERSION } from "../src/web-config.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const channelKey = /^[a-f0-9]{64}$/;

class RecordReader {
    header = new Uint8Array(4);
    data = null;
    offset = 0;

    read(bytes, receive) {
        let i = 0;
        while (i < bytes.length) {
            const out = this.data || this.header;
            const n = Math.min(out.length - this.offset, bytes.length - i);
            out.set(bytes.subarray(i, i + n), this.offset);
            this.offset += n;
            i += n;
            if (this.offset !== out.length) continue;
            this.offset = 0;
            if (!this.data) {
                const size = new DataView(out.buffer).getInt32(0);
                if (size > 131072 || size < -4096) throw new Error("Invalid relay size");
                if (!size) continue;
                this.binary = size > 0;
                this.data = new Uint8Array(Math.abs(size));
            } else {
                this.data = null;
                receive(this.binary ? out.buffer : decoder.decode(out));
            }
        }
    }
}

export class HttpsChannel {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    lifetime = new AbortController();
    seq = 0;
    ack = 0;
    pending = [];
    bufferedAmount = 0;
    active = new Set();
    lastWrite = 0;
    lastRead = 0;

    constructor(endpoint, relayHeaders = null) {
        this.url = new URL(endpoint);
        const socketRoute = !!relayHeaders && this.url.protocol === "wss:";
        if ((!socketRoute && this.url.protocol !== "https:") || this.url.username || this.url.password || this.url.hash) {
            throw new TypeError("Expected HTTPS");
        }
        this.relay = !!relayHeaders;
        this.protocol = "";
        if (socketRoute) {
            this.openSocket(relayHeaders);
            return;
        }
        if (typeof PerformanceObserver === "function") {
            this.observer = new PerformanceObserver(entries => {
                for (const event of entries.getEntries()) {
                    if (event.name !== this.url.href || !event.nextHopProtocol) continue;
                    this.protocol = ({ h3: "HTTP/3", h2: "HTTP/2", "http/1.1": "HTTP/1.1" })[event.nextHopProtocol] || "";
                }
            });
            this.observer.observe({ entryTypes: ["resource"] });
        }
        if (!this.relay) {
            if (this.url.search) throw new TypeError("Invalid signaling endpoint");
            this.url.pathname = this.url.pathname.replace(/\/+$/, "") + "/api/v2/signal";
        }
        this.start(relayHeaders).catch(() => this.fail());
    }

    request(method, headers, body, signal) {
        const fields = { ...headers };
        if (this.key) fields["X-Osmium-Channel"] = this.key;
        if (!this.relay) {
            fields["X-Client-Version"] = WEB_CLIENT_VERSION;
            if (this.key) fields["X-Osmium-Ack"] = String(this.ack);
        }
        return fetch(this.url, { method, body, headers: fields, signal, redirect: "error",
            credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
    }

    openSocket(headers) {
        const proof = headers?.["X-Osmium-Proof"];
        if (!this.relay || this.key || !channelKey.test(proof || "") || this.readyState !== 0 ||
            !["/relay", "/relay-audio"].includes(this.url.pathname)) throw new Error("Invalid relay upgrade");
        this.observer?.disconnect();
        const url = new URL(this.url);
        url.protocol = "wss:";
        const socket = this.socket = new WebSocket(url, ["osmium-relay-v2", "relay-proof." + proof]);
        socket.binaryType = "arraybuffer";
        socket.onopen = () => {
            if (socket.protocol !== "osmium-relay-v2") return this.fail();
            if (this.readyState !== 0) return;
            this.protocol = "WSS";
            this.readyState = 1;
            this.onopen?.();
        };
        socket.onmessage = ({ data }) => {
            if (this.readyState !== 1) return;
            if (typeof data === "string" ? data.length > 4096 : data.byteLength > 131072) return this.fail();
            this.onmessage?.({ data });
        };
        socket.onerror = () => this.fail();
        socket.onclose = event => this.close(event.wasClean ? event.code : 1006, false);
    }

    async start(headers) {
        let poll = false;
        while (this.readyState !== 3) {
            const reader = new AbortController();
            const signal = AbortSignal.any([reader.signal, this.lifetime.signal]);
            const timer = setTimeout(() => reader.abort(), this.key ? 25000 : 5000);
            try {
                const response = await this.request("GET", poll ? { "X-Osmium-Poll": "1" } : headers, null, signal);
                if (this.relay && [404, 405, 426, 501, 502, 504].includes(response.status)) {
                    return this.openSocket(headers);
                }
                const key = response.headers.get("X-Osmium-Channel");
                const mime = this.relay ? "application/octet-stream" : "text/event-stream";
                if (response.status !== 200 || !response.body || !channelKey.test(key || "") ||
                    (this.key && key !== this.key) || response.headers.get("Content-Type")?.split(";")[0] !== mime) {
                    throw new Error("Rejected channel");
                }
                this.key = key;
                if (this.relay) {
                    clearTimeout(timer);
                    this.open();
                    const records = new RecordReader();
                    await this.consume(response.body, data => {
                        records.read(data, value => this.onmessage?.({ data: value }));
                    });
                    throw new Error("Relay disconnected");
                }
                let pending = "";
                const text = new TextDecoder("utf-8", { fatal: true });
                await this.consume(response.body, data => {
                    pending += text.decode(data, { stream: true });
                    let end;
                    while ((end = pending.indexOf("\n\n")) >= 0) {
                        const block = pending.slice(0, end);
                        pending = pending.slice(end + 2);
                        clearTimeout(timer);
                        if (block === ": open") this.open();
                        if (block.startsWith(":")) continue;
                        if (block.startsWith("event: close\n")) {
                            this.close(Number(block.split("data: ")[1]) || 1006, false);
                            return;
                        }
                        const event = /^id: (\d+)\ndata: (.+)$/.exec(block);
                        if (!event || Number(event[1]) !== this.ack + 1 || this.readyState !== 1) {
                            throw new Error("Invalid event sequence");
                        }
                        this.ack++;
                        this.onmessage?.({ data: event[2] });
                    }
                    if (pending.length > 2097152) throw new Error("Oversized event");
                });
            } catch (error) {
                if (this.readyState === 3) return;
                if (this.relay && !this.key && reader.signal.aborted) return this.openSocket(headers);
                if (this.relay || poll || !(reader.signal.aborted || error instanceof TypeError)) throw error;
            } finally {
                clearTimeout(timer);
                reader.abort();
            }
            poll = true;
        }
    }

    async consume(body, receive) {
        const reader = body.getReader();
        try {
            while (this.readyState !== 3) {
                const { done, value } = await reader.read();
                if (done) return;
                this.lastRead = performance.now();
                receive(value);
            }
        } finally {
            reader.releaseLock();
        }
    }

    open() {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.lastRead = this.lastWrite = performance.now();
        this.timer = setInterval(() => {
            const now = performance.now();
            if (now - this.lastRead > (this.relay ? 16000 : 28000)) return this.fail();
            if (this.relay && now - this.lastWrite >= 3900) this.send(new Uint8Array(0));
        }, 2000);
        this.onopen?.();
    }

    send(value) {
        if (this.readyState !== 1) throw new Error("Closed channel");
        const text = typeof value === "string";
        const data = text ? encoder.encode(value) : new Uint8Array(value);
        if (this.relay ? data.length > (text ? 512 : 131072) : !text || data.length > 262144) {
            throw new RangeError("Invalid payload");
        }
        if (this.socket) {
            if (this.socket.bufferedAmount + data.length > 2097152) return this.fail();
            this.socket.send(value);
            return;
        }
        let packet = data;
        if (this.relay) {
            packet = new Uint8Array(4 + data.length);
            new DataView(packet.buffer).setInt32(0, text ? -data.length : data.length);
            packet.set(data, 4);
        }
        this.lastWrite = performance.now();
        this.bufferedAmount += packet.length;
        if (this.bufferedAmount > 2097152 || this.pending.length >= 1024) return this.fail();
        this.pending.push(packet);
        if (this.pending.length === 1) queueMicrotask(() => this.flush());
    }

    flush() {
        while (this.readyState === 1 && this.pending.length && this.active.size < (this.relay ? 4 : 1)) {
            if (this.active.size && this.seq - Math.min(...this.active) >= 6) return;
            let body = this.pending.shift();
            if (this.relay && this.pending.length && body.length + this.pending[0].length <= 262144) {
                const batch = [body];
                let length = body.length;
                while (this.pending.length && length + this.pending[0].length <= 262144) {
                    length += this.pending[0].length;
                    batch.push(this.pending.shift());
                }
                body = new Uint8Array(length);
                let i = 0;
                for (const part of batch) { body.set(part, i); i += part.length; }
            }
            const seq = ++this.seq;
            this.active.add(seq);
            this.post(seq, body).then(() => {
                this.active.delete(seq);
                this.bufferedAmount -= body.length;
                this.flush();
            }).catch(() => this.fail());
        }
    }

    async post(seq, body) {
        const headers = { "X-Osmium-Seq": String(seq), "Content-Type": this.relay ? "application/octet-stream" : "application/json" };
        for (let attempt = 0; ; attempt++) {
            try {
                const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(8000)]);
                const res = await this.request("POST", headers, body, signal);
                if (res.status !== 204) throw new Error("Rejected message");
                return;
            } catch (error) {
                if (this.relay || attempt || this.readyState === 3 || !(error instanceof TypeError)) throw error;
            }
        }
    }

    fail() {
        if (this.readyState === 3) return;
        this.onerror?.();
        this.close(1006, false);
    }

    close(code = 1000, notify = true) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.observer?.disconnect();
        clearInterval(this.timer);
        this.lifetime.abort();
        this.socket?.close();
        this.pending.length = 0;
        if (notify && this.key) this.request("DELETE", {}, null, AbortSignal.timeout(2000)).catch(() => {});
        queueMicrotask(() => this.onclose?.({ code, wasClean: code === 1000 }));
    }
}
