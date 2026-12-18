// Which server messages the chat shows. While the server is still working on
// a turn, its template reply is hidden (the typing dots stay) until the
// reworded one replaces it. If the server has stopped, the template shows,
// so a crash still leaves a reply.
export function shownMessages<T extends { role: "user" | "bot"; status: string }>(messages: T[], processing: boolean): T[] {
  return processing ? messages.filter((m) => !(m.role === "bot" && m.status === "template")) : messages;
}
