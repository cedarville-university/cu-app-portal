import nodemailer, { type Transporter } from "nodemailer";
import type Mail from "nodemailer/lib/mailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { SmtpConfig } from "./config";

export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export type MailSendResult = {
  provider: "smtp";
  providerMessageId?: string;
};

export type Mailer = {
  send(message: MailMessage): Promise<MailSendResult>;
};

type SendMailTransport = Pick<Transporter, "sendMail">;
type SmtpTimeouts = Pick<SMTPTransport.Options, "connectionTimeout" | "greetingTimeout" | "socketTimeout" | "dnsTimeout">;

function createTransport(config: SmtpConfig, timeouts?: SmtpTimeouts) {
  return nodemailer.createTransport({
    ...timeouts,
    host: config.host,
    port: config.port,
    secure: config.tlsMode === "ssl",
    requireTLS: config.tlsMode === "starttls",
    auth:
      config.username && config.password
        ? { user: config.username, pass: config.password }
        : undefined,
  });
}

export function createSmtpMailer({
  config,
  timeouts,
  transport = createTransport(config, timeouts),
}: {
  config: SmtpConfig;
  timeouts?: SmtpTimeouts;
  transport?: SendMailTransport;
}): Mailer {
  return {
    async send(message) {
      const result = await transport.sendMail({
        from: config.from,
        replyTo: config.replyTo,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        // Mandrill applies this override to both HTML and plain text per message.
        headers: { "X-MC-Track": "none" },
      } satisfies Mail.Options);

      return {
        provider: "smtp",
        providerMessageId:
          typeof result.messageId === "string" ? result.messageId : undefined,
      };
    },
  };
}
