import { McpServer } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ServiceContext } from "../../types.js";
import { textResult } from "../../utils/formatting.js";
import { BrowserApi } from "../../utils/browserApi.js";
import { mrkdwnToBlocks } from "../../utils/mrkdwn.js";
import { withErrorHandling } from "../../utils/errors.js";
import { pruneDraft } from "../../utils/pruning.js";
import { validateChannelId } from "../../utils/validate.js";

const NO_BROWSER_AUTH =
  "Slack drafts require browser-session tokens. Set SLACK_XOXC_<SLUG> and SLACK_XOXD_<SLUG> in ~/.config/openbrain/.env. See ~/Code/slack-mcp/README.md for extraction steps.";

function requireBrowserApi(ctx: ServiceContext): BrowserApi {
  if (!ctx.browserApi) throw new Error(NO_BROWSER_AUTH);
  return ctx.browserApi;
}

export function registerDraftsTools(server: McpServer, ctx: ServiceContext): void {
  server.registerTool(
    "slack_drafts_list",
    {
      description:
        "List draft messages saved in Slack. Drafts are pruned to a compact shape (id, last_updated_ts, destination, text) — best-effort, since drafts.list is an undocumented Slack endpoint; pass include_raw: true for the full payload. Drafts whose shape isn't recognized are returned raw automatically.",
      inputSchema: z.object({
        count: z.number().optional().default(20).describe("Number of drafts to return"),
        cursor: z.string().optional().describe("Pagination cursor for next page"),
        include_raw: z
          .boolean()
          .optional()
          .default(false)
          .describe("Return full, unpruned draft objects instead of the compact default"),
      }),
    },
    withErrorHandling(ctx.slug, async ({ count, cursor, include_raw }) => {
      const api = requireBrowserApi(ctx);
      const res = await api("drafts.list", { count, cursor });
      // drafts.list is an undocumented internal endpoint — if the response
      // doesn't have the `drafts` array we expect, fall back to returning it
      // unpruned rather than silently dropping data. (pruneDraft has its own
      // per-draft raw fallback for unrecognized item shapes.)
      if (include_raw || !Array.isArray(res.drafts)) return textResult(res);
      return textResult({
        ...res,
        drafts: res.drafts.map((d) => pruneDraft(d as Record<string, unknown>)),
      });
    })
  );

  server.registerTool(
    "slack_drafts_create",
    {
      description:
        "Create a draft message in a channel, DM, or thread (appears in Slack's Drafts section). Only one draft per channel is allowed — if one exists already, use slack_drafts_edit instead.",
      inputSchema: z.object({
        channel_id: z.string().describe("Channel or DM ID to draft the message in"),
        text: z
          .string()
          .describe("Draft message text (Slack mrkdwn — *bold*, `code`, <url|link>, etc.)"),
        thread_ts: z.string().optional().describe("Thread timestamp to draft a reply to"),
      }),
    },
    withErrorHandling(ctx.slug, async ({ channel_id, text, thread_ts }) => {
      validateChannelId(channel_id);
      const api = requireBrowserApi(ctx);
      const destination: Record<string, unknown> = { channel_id };
      if (thread_ts) {
        destination.thread_ts = thread_ts;
        destination.broadcast = false;
      }
      const res = await api("drafts.create", {
        client_msg_id: randomUUID(),
        destinations: JSON.stringify([destination]),
        blocks: JSON.stringify(mrkdwnToBlocks(text)),
        file_ids: "[]",
        is_from_composer: false,
      });
      return textResult(res);
    })
  );

  server.registerTool(
    "slack_drafts_edit",
    {
      description: "Edit an existing draft message (replaces text and/or destination)",
      inputSchema: z.object({
        draft_id: z.string().describe("ID of the draft to edit (from slack_drafts_list)"),
        channel_id: z.string().describe("Channel or DM ID the draft is in"),
        text: z.string().describe("Updated draft text (Slack mrkdwn)"),
        thread_ts: z.string().optional().describe("Thread timestamp if draft is a reply"),
      }),
    },
    withErrorHandling(ctx.slug, async ({ draft_id, channel_id, text, thread_ts }) => {
      validateChannelId(channel_id);
      const api = requireBrowserApi(ctx);
      const destination: Record<string, unknown> = { channel_id };
      if (thread_ts) {
        destination.thread_ts = thread_ts;
        destination.broadcast = false;
      }
      const res = await api("drafts.editMessage", {
        draft_id,
        destinations: JSON.stringify([destination]),
        blocks: JSON.stringify(mrkdwnToBlocks(text)),
        file_ids: "[]",
      });
      return textResult(res);
    })
  );

  server.registerTool(
    "slack_drafts_delete",
    {
      description: "Delete a draft by id.",
      inputSchema: z.object({
        draft_id: z.string().describe("ID of the draft to delete (from slack_drafts_list)"),
      }),
    },
    withErrorHandling(ctx.slug, async ({ draft_id }) => {
      const api = requireBrowserApi(ctx);
      // Slack expects client_last_updated_ts to be the *current* epoch time
      // the client is performing the delete, not the draft's stored
      // last_updated_ts. Naming is misleading — verified empirically.
      const nowTs = (Date.now() / 1000).toFixed(6);
      const res = await api("drafts.delete", {
        draft_id,
        client_last_updated_ts: nowTs,
      });
      return textResult(res);
    })
  );
}
