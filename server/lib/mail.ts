import type { Env } from "../env.ts";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  enabled: boolean;
  /** Returns whether the message was handed to the mail server. */
  send: (mail: Mail) => Promise<boolean>;
}

export function createMailer(env: Env): Mailer {
  if (!env.SMTP_URL) return { enabled: false, send: async () => false };
  const transport = import("nodemailer").then(({ createTransport }) => createTransport(env.SMTP_URL!));
  return {
    enabled: true,
    send: async (mail) => {
      try {
        await (await transport).sendMail({ from: env.SMTP_FROM, ...mail });
        return true;
      } catch (error) {
        console.error(`Could not send “${mail.subject}”:`, error instanceof Error ? error.message : error);
        return false;
      }
    },
  };
}
