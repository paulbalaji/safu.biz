import type { Response } from "playwright";

type SettlementPhase =
  | "contract ABI token discovery"
  | "native batch destination token discovery"
  | "queue token destination discovery"
  | "incoming transfer destination discovery";

/** Playwright's Response.finished() does not use the page's default timeout. */
export async function waitForResponseFinished(
  response: Pick<Response, "finished">,
  phase: SettlementPhase,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      response.finished(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Response settlement timed out after 10000 ms: ${phase}`));
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
