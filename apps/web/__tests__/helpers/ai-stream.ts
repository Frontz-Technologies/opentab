export type UiStreamChunk = { type: string } & Record<string, unknown>;

/** Reads a UI message stream (SSE) response into its parsed JSON chunks. */
export async function parseUiStreamChunks(
  response: Response,
): Promise<UiStreamChunk[]> {
  const body = await response.text();
  const chunks: UiStreamChunk[] = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice("data: ".length).trim();
    if (payload === "[DONE]") continue;
    chunks.push(JSON.parse(payload) as UiStreamChunk);
  }
  return chunks;
}
