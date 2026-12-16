export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Same key on a retry, so the mail service sends it once even if our first call timed out. */
  idempotencyKey: string;
}

export interface Mailer {
  send(email: Email): Promise<void>;
}

/** Keeps the e-mails in memory. The simulator page shows them; tests can make it fail. */
export class MemoryMailer implements Mailer {
  readonly sent: Email[] = [];
  failNext = 0;

  async send(email: Email): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("mail service unavailable (simulated)");
    }
    if (this.sent.some((e) => e.idempotencyKey === email.idempotencyKey)) return;
    this.sent.push(email);
  }
}

/** Resend's REST API (POST /emails) with its Idempotency-Key header. */
export class ResendMailer implements Mailer {
  private readonly apiKey: string;
  private readonly from: string;

  constructor(apiKey: string, from: string) {
    this.apiKey = apiKey;
    this.from = from;
  }

  async send(email: Email): Promise<void> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": email.idempotencyKey,
      },
      body: JSON.stringify({ from: this.from, to: [email.to], subject: email.subject, html: email.html, text: email.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`resend answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
