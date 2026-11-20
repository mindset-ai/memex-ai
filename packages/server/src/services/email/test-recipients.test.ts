// spec-635 dec-5 (ac-17): in prod the sender refuses reserved test domains. Postmark is
// never called and nothing is logged as sent. Int and dev still send to them, which is
// how local and int test flows work.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

const recordEmailComm = vi.fn().mockResolvedValue(null);
vi.mock("../comms-log.js", () => ({ recordEmailComm: (...a: unknown[]) => recordEmailComm(...a) }));
import { PostmarkEmailSender } from "./sender.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const savedEnv = { ...process.env };

function stubFetch() {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ MessageID: "pm-1" }) });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const send = (to: string) =>
  new PostmarkEmailSender("tok", "from@memex.ai", "broadcast-tok").send({ to, subject: "Hi", text: "body" });

afterEach(() => {
  vi.unstubAllGlobals();
  recordEmailComm.mockClear();
  process.env = { ...savedEnv };
});

describe("spec-635: prod never mails a reserved test domain (ac-17)", () => {
  it.each(["x@example.com", "x@example.co.uk", "x@acme.test", "x@acme.invalid", "x@test.local"])(
    "prod refuses %s: no Postmark call, no comms_log row",
    async (to) => {
      tagAc(AC(17));
      tagAc(AC(5));
      process.env.APP_BASE_URL = "https://memex.ai";
      const fetchMock = stubFetch();
      await send(to);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(recordEmailComm).not.toHaveBeenCalled();
    },
  );

  it("prod still sends to external and internal addresses", async () => {
    tagAc(AC(17));
    process.env.APP_BASE_URL = "https://memex.ai";
    const fetchMock = stubFetch();
    await send("someone@acme.com");
    await send("someone@mindset.ai");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("int still sends to a test domain", async () => {
    tagAc(AC(17));
    process.env.APP_BASE_URL = "https://int.memex.ai";
    const fetchMock = stubFetch();
    await send("x@acme.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
