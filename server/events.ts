import type { WebSocket } from "ws";

/**
 * Tells browsers that something changed so they can fetch it again. Events
 * carry ids only; reading the data goes through the usual permission checks.
 */
export type LiveEvent =
  | { type: "tree" }
  | { type: "page"; id: string }
  | { type: "database"; id: string }
  | { type: "comments"; id: string }
  | { type: "notifications" }
  | { type: "members" }
  | { type: "sections" }
  | { type: "workspace" };

export class Events {
  private sockets = new Map<WebSocket, { userId: string; sessionId: string }>();

  add(socket: WebSocket, who: { userId: string; sessionId: string }): void {
    this.sockets.set(socket, who);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.terminate());
  }

  broadcast(...events: LiveEvent[]): void {
    for (const socket of this.sockets.keys()) this.write(socket, events);
  }

  toUser(userId: string, ...events: LiveEvent[]): void {
    for (const [socket, who] of this.sockets) if (who.userId === userId) this.write(socket, events);
  }

  disconnect(match: (who: { userId: string; sessionId: string }) => boolean): void {
    for (const [socket, who] of this.sockets) if (match(who)) socket.close(4401, "Signed out");
  }

  private write(socket: WebSocket, events: LiveEvent[]): void {
    if (socket.readyState === socket.OPEN) for (const event of events) socket.send(JSON.stringify(event));
  }

  close(): void {
    for (const socket of this.sockets.keys()) socket.terminate();
  }
}
