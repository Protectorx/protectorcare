// Amazon SES v2 identity + configuration-set calls used by tenant-email-domain. The signed fetch is
// injected (aws4fetch's AwsClient.fetch in the edge function, a stub in vitest), so this file has no
// network or Deno dependency of its own.
//
// API reference (SES v2 REST): CreateEmailIdentity POST /v2/email/identities; GetEmailIdentity GET
// /v2/email/identities/{id}; DeleteEmailIdentity DELETE /v2/email/identities/{id};
// PutEmailIdentityMailFromAttributes PUT /v2/email/identities/{id}/mail-from; CreateConfigurationSet
// POST /v2/email/configuration-sets; CreateConfigurationSetEventDestination POST
// /v2/email/configuration-sets/{name}/event-destinations; DeleteConfigurationSet DELETE
// /v2/email/configuration-sets/{name}.

export type SignedFetch = (url: string, init: RequestInit) => Promise<Response>;

export class SesApiError extends Error {
  status: number;
  type: string;
  constructor(status: number, type: string, message: string) {
    super(message);
    this.name = "SesApiError";
    this.status = status;
    this.type = type;
  }
  get alreadyExists(): boolean { return this.type === "AlreadyExistsException" || this.status === 409; }
  get notFound(): boolean { return this.type === "NotFoundException" || this.status === 404; }
}

export interface SesIdentityApi {
  createConfigurationSet(name: string): Promise<"created" | "exists">;
  createSnsEventDestination(configSet: string, topicArn: string): Promise<"created" | "exists">;
  deleteConfigurationSet(name: string): Promise<"deleted" | "absent">;
  createEmailIdentity(domain: string, configSet: string | null): Promise<unknown>;
  putMailFrom(domain: string, mailFromDomain: string): Promise<void>;
  getEmailIdentity(domain: string): Promise<unknown>;
  deleteEmailIdentity(domain: string): Promise<"deleted" | "absent">;
}

export function sesIdentityApi(fetcher: SignedFetch, region: string): SesIdentityApi {
  const base = `https://email.${region}.amazonaws.com/v2/email`;

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetcher(`${base}${path}`, {
        method,
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new SesApiError(503, "NetworkError", `Amazon SES could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
    const raw = await res.text().catch(() => "");
    if (res.ok) {
      if (!raw) return {};
      try { return JSON.parse(raw); } catch { return {}; }
    }
    let message = raw.slice(0, 500);
    let type = (res.headers.get("x-amzn-errortype") ?? "").split(":")[0];
    try {
      const j = JSON.parse(raw) as { message?: string; Message?: string; __type?: string };
      message = j.message ?? j.Message ?? message;
      if (!type && j.__type) type = String(j.__type).split("#").pop() ?? "";
    } catch { /* not JSON */ }
    throw new SesApiError(res.status, type || `HTTP${res.status}`, message || `Amazon SES answered HTTP ${res.status}`);
  }

  const enc = encodeURIComponent;
  return {
    async createConfigurationSet(name) {
      try {
        await call("POST", "/configuration-sets", {
          ConfigurationSetName: name,
          ReputationOptions: { ReputationMetricsEnabled: true },
          SendingOptions: { SendingEnabled: true },
        });
        return "created";
      } catch (e) {
        if (e instanceof SesApiError && e.alreadyExists) return "exists";
        throw e;
      }
    },
    async createSnsEventDestination(configSet, topicArn) {
      try {
        await call("POST", `/configuration-sets/${enc(configSet)}/event-destinations`, {
          EventDestinationName: "bounce-complaint-sns",
          EventDestination: {
            Enabled: true,
            MatchingEventTypes: ["BOUNCE", "COMPLAINT"],
            SnsDestination: { TopicArn: topicArn },
          },
        });
        return "created";
      } catch (e) {
        if (e instanceof SesApiError && e.alreadyExists) return "exists";
        throw e;
      }
    },
    async deleteConfigurationSet(name) {
      try {
        await call("DELETE", `/configuration-sets/${enc(name)}`);
        return "deleted";
      } catch (e) {
        if (e instanceof SesApiError && e.notFound) return "absent";
        throw e;
      }
    },
    createEmailIdentity(domain, configSet) {
      const body: Record<string, unknown> = {
        EmailIdentity: domain,
        // Easy DKIM: SES generates the key pair; only the key length is chosen.
        DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
      };
      if (configSet) body.ConfigurationSetName = configSet;
      return call("POST", "/identities", body);
    },
    async putMailFrom(domain, mailFromDomain) {
      await call("PUT", `/identities/${enc(domain)}/mail-from`, {
        MailFromDomain: mailFromDomain,
        // Until the MX record is live SES uses its own MAIL FROM rather than refusing to send.
        BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
      });
    },
    getEmailIdentity(domain) {
      return call("GET", `/identities/${enc(domain)}`);
    },
    async deleteEmailIdentity(domain) {
      try {
        await call("DELETE", `/identities/${enc(domain)}`);
        return "deleted";
      } catch (e) {
        if (e instanceof SesApiError && e.notFound) return "absent";
        throw e;
      }
    },
  };
}
