"use client";

import { Clock, FileEdit, History, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ScannerCommitSummary, ScannerDraftRecord } from "@/lib/types";

interface ScannerDraftsPanelProps {
  mode: "drafts" | "history";
  drafts: ScannerDraftRecord[];
  history: ScannerCommitSummary[];
  loading: boolean;
  onOpenDraft: (draft: ScannerDraftRecord) => void;
  onDeleteDraft: (id: string) => void;
}

export function ScannerDraftsPanel({
  mode,
  drafts,
  history,
  loading,
  onOpenDraft,
  onDeleteDraft,
}: ScannerDraftsPanelProps) {
  const unapprovedDrafts = drafts.filter((d) => d.status !== "approved");

  if (mode === "drafts") {
    return (
      <Card className="border-slate-800 bg-slate-900/60">
        <CardHeader>
          <CardTitle className="text-foreground flex items-center gap-2">
            <FileEdit className="h-5 w-5 text-amber-400" />
            Saved Scanner Drafts (Isolated from Live Stock)
          </CardTitle>
          <CardDescription className="text-muted">
            Incomplete scans saved as Draft – Incomplete stay here for review and never appear in POS, Pharmacist, or Customer Portal until completed and approved.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-slate-400 py-8 text-center">Loading saved drafts...</p>
          ) : unapprovedDrafts.length === 0 ? (
            <div className="text-center py-12 text-slate-400">
              <Clock className="h-10 w-10 mx-auto mb-2 opacity-50" />
              <p>No incomplete drafts saved.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {unapprovedDrafts.map((draft) => (
                <div
                  key={draft.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/80 p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white text-sm">{draft.title}</span>
                      <Badge
                        className={
                          draft.status === "draft_incomplete"
                            ? "bg-amber-500/20 text-amber-300 border-amber-500/30"
                            : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                        }
                      >
                        {draft.status === "draft_incomplete" ? "Draft – Incomplete" : "Ready for Approval"}
                      </Badge>
                      <span className="text-xs text-slate-400">
                        {draft.items.length} row(s) · {draft.pageCount} page(s) · {draft.documentType.replace(/_/g, " ")}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      Updated {new Date(draft.updatedAt).toLocaleString()}
                      {draft.creatorName ? ` · By ${draft.creatorName}` : ""}
                      {draft.missingCount > 0 ? ` · ${draft.missingCount} row(s) missing fields` : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      onClick={() => onOpenDraft(draft)}
                      className="bg-teal-600 hover:bg-teal-500 text-white font-semibold"
                    >
                      Reopen &amp; Edit
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => onDeleteDraft(draft.id)}
                      title="Delete Draft"
                      className="text-red-400 hover:bg-red-500/20"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-slate-800 bg-slate-900/60">
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <History className="h-5 w-5 text-teal-400" />
          Scanner Import Audit History
        </CardTitle>
        <CardDescription className="text-muted">
          PostgreSQL-persisted record of approved scanner sessions, stock additions, replacements, and skipped rows.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <p className="text-sm text-slate-400 py-8 text-center">Loading import history...</p>
        ) : history.length === 0 ? (
          <div className="text-center py-12 text-slate-400">
            <Clock className="h-10 w-10 mx-auto mb-2 opacity-50" />
            <p>No committed scanner imports recorded yet.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {history.map((rec) => (
              <div
                key={rec.idempotencyKey}
                className="p-4 rounded-xl border border-slate-800 bg-slate-950/80 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <div>
                    <span className="text-sm font-semibold text-white">
                      {new Date(rec.committedAt).toLocaleString()}
                    </span>
                    <span className="text-xs text-slate-400 ml-3">
                      Approved by {rec.committedByName} ({rec.committedByRole})
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30">
                      +{rec.addedCount} Added
                    </Badge>
                    <Badge className="bg-blue-500/20 text-blue-300 border-blue-500/30">
                      {rec.updatedCount} Stock Updated
                    </Badge>
                    {rec.replacedCount > 0 && (
                      <Badge className="bg-amber-500/20 text-amber-300 border-amber-500/30">
                        {rec.replacedCount} Replaced
                      </Badge>
                    )}
                    {rec.skippedCount > 0 && (
                      <Badge className="bg-slate-700 text-slate-300">
                        {rec.skippedCount} Skipped
                      </Badge>
                    )}
                  </div>
                </div>

                {rec.details && rec.details.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
                    {rec.details.map((d, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between p-2 rounded bg-slate-900 border border-slate-800 gap-2"
                      >
                        <span className="text-slate-200 truncate font-medium">{d.name}</span>
                        <span
                          className={
                            d.status === "success"
                              ? "text-emerald-400 font-semibold shrink-0 tabular-nums"
                              : "text-slate-400 shrink-0"
                          }
                        >
                          {d.action === "add_to_batch" && d.previousQty !== undefined && d.newQty !== undefined
                            ? `${d.previousQty} → ${d.newQty}`
                            : `${d.action.replace(/_/g, " ")}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
