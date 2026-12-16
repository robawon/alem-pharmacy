"use client";

import { Fragment, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  GitMerge,
  Info,
  Search,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CategorySelect } from "@/components/ui/CategorySelect";
import { Input } from "@/components/ui/input";
import type {
  ConfidenceLevel,
  DrugCategory,
  ScannerMedicineRow,
  ScannerRowAction,
} from "@/lib/types";

interface ScannerReviewTableProps {
  items: ScannerMedicineRow[];
  onUpdateRow: (tempId: string, patch: Partial<ScannerMedicineRow>) => void;
  onDuplicateRow: (row: ScannerMedicineRow) => void;
  onDeleteRow: (tempId: string) => void;
}

type FilterMode = "all" | "needs_review" | "matched" | "new";

function confidenceDot(level: ConfidenceLevel): string {
  if (level === "high") return "bg-emerald-400";
  if (level === "medium") return "bg-amber-400";
  return "bg-rose-400";
}

function confidenceLabel(level: ConfidenceLevel): string {
  if (level === "high") return "High confidence";
  if (level === "medium") return "Medium confidence";
  return "Low confidence — verify";
}

export function ScannerReviewTable({
  items,
  onUpdateRow,
  onDuplicateRow,
  onDeleteRow,
}: ScannerReviewTableProps) {
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((row) => {
      if (filterMode === "needs_review" && !row.needsReview) return false;
      if (filterMode === "matched" && row.candidateMatches.length === 0) return false;
      if (filterMode === "new" && row.candidateMatches.length > 0) return false;
      if (!q) return true;
      return (
        row.drugName.toLowerCase().includes(q) ||
        row.genericName.toLowerCase().includes(q) ||
        row.brandName.toLowerCase().includes(q) ||
        row.batchNumber.toLowerCase().includes(q) ||
        row.barcode.toLowerCase().includes(q)
      );
    });
  }, [items, filterMode, searchQuery]);

  return (
    <div className="space-y-3">
      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "all", label: `All (${items.length})` },
              {
                key: "needs_review",
                label: `Needs Review (${items.filter((i) => i.needsReview).length})`,
              },
              {
                key: "matched",
                label: `Matched (${items.filter((i) => i.candidateMatches.length > 0).length})`,
              },
              {
                key: "new",
                label: `Unmatched (${items.filter((i) => i.candidateMatches.length === 0).length})`,
              },
            ] as const
          ).map((tab) => (
            <Button
              key={tab.key}
              type="button"
              size="sm"
              variant={filterMode === tab.key ? "default" : "ghost"}
              onClick={() => setFilterMode(tab.key)}
              className={
                filterMode === tab.key
                  ? "bg-teal-600 hover:bg-teal-500 text-white text-xs h-8"
                  : "text-slate-400 hover:text-slate-200 text-xs h-8"
              }
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by name, generic, batch..."
            className="h-8 pl-8 text-xs border-slate-700 bg-slate-950"
          />
        </div>
      </div>

      {/* Structured Review Table */}
      <Card className="border-slate-800 bg-slate-900/70 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-200">
            <thead className="bg-slate-950 text-[11px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-3">Medicine & Confidence</th>
                <th className="p-3">Category</th>
                <th className="p-3">Batch & Expiry</th>
                <th className="p-3">Qty</th>
                <th className="p-3">Buy / Sell (ETB)</th>
                <th className="p-3">Catalog Match & Action</th>
                <th className="p-3 text-right">Row</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-400">
                    No medicine rows match the current filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((row) => {
                  const isExpanded = Boolean(expandedIds[row.tempId]);
                  const batchCandidates = row.candidateMatches.filter((c) => Boolean(c.batchId));
                  const activeCandidate =
                    row.candidateMatches.find(
                      (c) =>
                        (row.selectedBatchId && c.batchId === row.selectedBatchId) ||
                        (row.selectedCatalogId && c.catalogId === row.selectedCatalogId)
                    ) || row.candidateMatches[0];

                  const existingPriceDiffers =
                    Boolean(activeCandidate) &&
                    (row.action === "add_to_batch" || row.action === "replace_batch") &&
                    row.sellingPrice !== "" &&
                    activeCandidate.unitPrice > 0 &&
                    Math.abs(Number(row.sellingPrice) - activeCandidate.unitPrice) > 0.01;

                  const addPreviewQty =
                    row.action === "add_to_batch" && activeCandidate
                      ? activeCandidate.quantity + (Number(row.quantity) || 0)
                      : null;

                  return (
                    <Fragment key={row.tempId}>
                      <tr
                        className={`align-top transition-colors ${
                          row.action === "skip"
                            ? "opacity-55 bg-slate-950/60 border-l-4 border-l-slate-600"
                            : row.needsReview
                            ? "bg-amber-500/5 border-l-4 border-l-amber-500"
                            : row.candidateMatches.length > 0
                            ? "bg-blue-500/5 border-l-4 border-l-blue-500"
                            : "border-l-4 border-l-emerald-500"
                        }`}
                      >
                        {/* Medicine Name & Raw OCR Preservation */}
                        <td className="p-3 min-w-[235px] space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="inline-flex items-center gap-1.5 text-[11px] text-slate-400"
                              title={confidenceLabel(row.overallConfidence)}
                            >
                              <span
                                className={`h-2 w-2 rounded-full ${confidenceDot(row.overallConfidence)}`}
                              />
                              {row.overallConfidence.toUpperCase()}
                            </span>
                            {row.sourceLabel && (
                              <span className="text-[10px] text-slate-500 truncate max-w-[130px]">
                                {row.sourceLabel}
                              </span>
                            )}
                          </div>

                          <Input
                            value={row.drugName}
                            onChange={(e) => onUpdateRow(row.tempId, { drugName: e.target.value })}
                            placeholder="Medicine Name & Strength"
                            className={`h-8 text-xs font-medium ${
                              !row.drugName.trim()
                                ? "border-red-500 bg-red-500/10"
                                : row.fieldConfidence.name === "low"
                                ? "border-amber-500/60 bg-amber-500/5"
                                : "border-slate-700 bg-slate-950"
                            }`}
                          />

                          {row.rawExtractedName &&
                            row.rawExtractedName.trim() !== row.drugName.trim() && (
                              <p className="text-[10px] text-slate-400">
                                Scanned text:{" "}
                                <span className="text-slate-300 font-medium">
                                  {row.rawExtractedName}
                                </span>
                              </p>
                            )}

                          <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-400">
                            {row.genericName && <span>Generic: {row.genericName}</span>}
                            {row.strength && <span>• {row.strength}</span>}
                            {row.dosageForm && <span>• {row.dosageForm}</span>}
                          </div>

                          {row.missingFields.length > 0 && row.action !== "skip" && (
                            <p className="text-[11px] text-amber-300 flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              Missing: {row.missingFields.join(", ")}
                            </p>
                          )}
                          {row.warnings.map((w, wIdx) => (
                            <p key={wIdx} className="text-[11px] text-orange-300 flex items-center gap-1">
                              <Info className="h-3 w-3 shrink-0" />
                              {w}
                            </p>
                          ))}
                        </td>

                        {/* Category */}
                        <td className="p-3 min-w-[175px] space-y-1">
                          <CategorySelect
                            value={row.category}
                            onChange={(val: DrugCategory) =>
                              onUpdateRow(row.tempId, { category: val })
                            }
                            placeholder="Select Category..."
                          />
                          {row.categorySuggestionReason && (
                            <p className="text-[10px] text-slate-400 leading-tight">
                              {row.categorySuggestionReason}
                            </p>
                          )}
                        </td>

                        {/* Batch & Expiry */}
                        <td className="p-3 min-w-[140px] space-y-1.5">
                          <Input
                            value={row.batchNumber}
                            onChange={(e) =>
                              onUpdateRow(row.tempId, { batchNumber: e.target.value })
                            }
                            placeholder="Batch No"
                            className={`h-8 text-xs font-mono ${
                              !row.batchNumber.trim() && row.action !== "skip"
                                ? "border-amber-500 bg-amber-500/10"
                                : "border-slate-700 bg-slate-950"
                            }`}
                          />
                          <Input
                            value={row.expiryDate}
                            onChange={(e) =>
                              onUpdateRow(row.tempId, { expiryDate: e.target.value })
                            }
                            placeholder="YYYY-MM or YYYY-MM-DD"
                            className={`h-8 text-xs tabular-nums ${
                              !row.expiryDate.trim() && row.action !== "skip"
                                ? "border-amber-500 bg-amber-500/10"
                                : "border-slate-700 bg-slate-950"
                            }`}
                          />
                        </td>

                        {/* Quantity */}
                        <td className="p-3 w-24 space-y-1">
                          <Input
                            type="number"
                            min={1}
                            value={row.quantity}
                            onChange={(e) =>
                              onUpdateRow(row.tempId, {
                                quantity:
                                  e.target.value === "" ? "" : Math.max(0, Number(e.target.value)),
                              })
                            }
                            placeholder="Qty"
                            className={`h-8 text-xs tabular-nums ${
                              row.quantity === "" && row.action !== "skip"
                                ? "border-amber-500 bg-amber-500/10"
                                : "border-slate-700 bg-slate-950"
                            }`}
                          />
                          {addPreviewQty !== null && (
                            <p className="text-[10px] text-blue-300 tabular-nums font-medium">
                              {activeCandidate!.quantity} + {Number(row.quantity) || 0} ={" "}
                              <strong>{addPreviewQty}</strong>
                            </p>
                          )}
                        </td>

                        {/* Purchase & Selling Prices (ETB) */}
                        <td className="p-3 min-w-[140px] space-y-1.5">
                          <div className="space-y-0.5">
                            <label className="text-[10px] text-slate-400">
                              Purchase (ETB){row.unitPriceCalculated ? " · Auto" : ""}
                            </label>
                            <Input
                              type="number"
                              step="0.01"
                              min={0}
                              value={row.purchasePrice}
                              onChange={(e) =>
                                onUpdateRow(row.tempId, {
                                  purchasePrice:
                                    e.target.value === "" ? "" : Number(e.target.value),
                                  unitPriceCalculated: false,
                                })
                              }
                              placeholder="Cost ETB"
                              className="h-7 text-xs tabular-nums border-slate-700 bg-slate-950"
                            />
                          </div>
                          <div className="space-y-0.5">
                            <label className="text-[10px] text-slate-400">Selling (ETB)</label>
                            <Input
                              type="number"
                              step="0.01"
                              min={0}
                              value={row.sellingPrice}
                              onChange={(e) =>
                                onUpdateRow(row.tempId, {
                                  sellingPrice:
                                    e.target.value === "" ? "" : Number(e.target.value),
                                })
                              }
                              placeholder="Sell ETB"
                              className={`h-7 text-xs tabular-nums ${
                                (row.sellingPrice === "" || Number(row.sellingPrice) <= 0) &&
                                row.action !== "skip"
                                  ? "border-amber-500 bg-amber-500/10"
                                  : "border-slate-700 bg-slate-950"
                              }`}
                            />
                          </div>
                        </td>

                        {/* Catalog / Batch Match & Action */}
                        <td className="p-3 min-w-[230px] space-y-2">
                          <select
                            value={row.action}
                            onChange={(e) => {
                              const nextAction = e.target.value as ScannerRowAction;
                              onUpdateRow(row.tempId, {
                                action: nextAction,
                                selectedBatchId:
                                  nextAction === "add_to_batch" || nextAction === "replace_batch"
                                    ? row.selectedBatchId || batchCandidates[0]?.batchId
                                    : undefined,
                                confirmBatchReplace:
                                  nextAction === "replace_batch"
                                    ? Boolean(row.confirmBatchReplace)
                                    : false,
                              });
                            }}
                            className="w-full h-8 rounded-md border border-slate-700 bg-slate-950 px-2 text-xs text-slate-100"
                          >
                            <option value="create_new">Create New Medicine</option>
                            {row.candidateMatches.length > 0 && (
                              <option value="new_batch">Add New Batch to Existing</option>
                            )}
                            {batchCandidates.length > 0 && (
                              <option value="add_to_batch">Add Qty to Existing Batch</option>
                            )}
                            {batchCandidates.length > 0 && (
                              <option value="replace_batch">Replace Existing Batch</option>
                            )}
                            <option value="skip">Skip Row</option>
                          </select>

                          {/* Target Batch selector when multiple batches match */}
                          {(row.action === "add_to_batch" || row.action === "replace_batch") &&
                            batchCandidates.length > 0 && (
                              <select
                                value={row.selectedBatchId || batchCandidates[0]?.batchId || ""}
                                onChange={(e) => {
                                  const match = batchCandidates.find(
                                    (c) => c.batchId === e.target.value
                                  );
                                  onUpdateRow(row.tempId, {
                                    selectedBatchId: e.target.value,
                                    selectedCatalogId: match?.catalogId,
                                  });
                                }}
                                className="w-full h-7 rounded-md border border-blue-500/40 bg-slate-950 px-2 text-[11px] text-blue-200"
                              >
                                {batchCandidates.map((c) => (
                                  <option key={c.batchId} value={c.batchId}>
                                    {c.batchNumber} — Qty {c.quantity} ({c.unitPrice} ETB, Exp{" "}
                                    {c.expiryDate || "?"})
                                  </option>
                                ))}
                              </select>
                            )}

                          {activeCandidate && row.action !== "skip" && (
                            <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-2 text-[11px] space-y-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold text-blue-300 truncate flex items-center gap-1">
                                  <GitMerge className="h-3 w-3 shrink-0" />
                                  {activeCandidate.drugName}
                                </span>
                                <Badge className="bg-blue-500/15 text-blue-300 border-blue-500/30 text-[10px]">
                                  {activeCandidate.score}%
                                </Badge>
                              </div>
                              <p className="text-[10px] text-slate-400">
                                {activeCandidate.reasons.join(" · ")}
                              </p>
                              {row.action === "create_new" && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateRow(row.tempId, {
                                      action: activeCandidate.batchId
                                        ? "new_batch"
                                        : "create_new",
                                      selectedCatalogId: activeCandidate.catalogId,
                                      category: activeCandidate.category || row.category,
                                    })
                                  }
                                  className="text-[10px] text-teal-400 hover:underline font-medium"
                                >
                                  Link to this catalog medicine as New Batch
                                </button>
                              )}
                            </div>
                          )}

                          {row.action === "replace_batch" && (
                            <label className="flex items-start gap-1.5 rounded border border-red-500/40 bg-red-500/10 p-1.5 text-[11px] text-red-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(row.confirmBatchReplace)}
                                onChange={(e) =>
                                  onUpdateRow(row.tempId, {
                                    confirmBatchReplace: e.target.checked,
                                  })
                                }
                                className="mt-0.5"
                              />
                              <span>
                                Confirm batch replacement (overwrites batch stock &amp; expiry)
                              </span>
                            </label>
                          )}

                          {existingPriceDiffers && (
                            <label className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(row.confirmPriceChange)}
                                onChange={(e) =>
                                  onUpdateRow(row.tempId, {
                                    confirmPriceChange: e.target.checked,
                                  })
                                }
                                className="mt-0.5"
                              />
                              <span>
                                Confirm price update ({activeCandidate?.unitPrice} →{" "}
                                {row.sellingPrice} ETB)
                              </span>
                            </label>
                          )}
                        </td>

                        {/* Row Actions */}
                        <td className="p-3 text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              onClick={() => toggleExpand(row.tempId)}
                              title="More medicine details"
                              className="h-7 w-7 text-slate-400 hover:text-white"
                            >
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              onClick={() => onDuplicateRow(row)}
                              title="Duplicate Row"
                              className="h-7 w-7 text-slate-400 hover:text-white"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              onClick={() => onDeleteRow(row.tempId)}
                              title="Delete Row"
                              className="h-7 w-7 text-red-400 hover:bg-red-500/20"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                          {!row.needsReview && row.action !== "skip" && (
                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" /> Ready
                            </span>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Clinical & Supplier Details Row */}
                      {isExpanded && (
                        <tr key={`${row.tempId}-details`} className="bg-slate-950/90">
                          <td colSpan={7} className="p-3 border-t border-slate-800/80">
                            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                              <div>
                                <label className="text-[10px] text-slate-400">Brand Name</label>
                                <Input
                                  value={row.brandName}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { brandName: e.target.value })
                                  }
                                  placeholder="e.g. Augmentin"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">Generic Name</label>
                                <Input
                                  value={row.genericName}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { genericName: e.target.value })
                                  }
                                  placeholder="e.g. Amoxicillin"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">Strength</label>
                                <Input
                                  value={row.strength}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { strength: e.target.value })
                                  }
                                  placeholder="e.g. 500mg"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">Dosage Form</label>
                                <Input
                                  value={row.dosageForm}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { dosageForm: e.target.value })
                                  }
                                  placeholder="Tablet / Syrup"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">
                                  Active Ingredient
                                </label>
                                <Input
                                  value={row.activeIngredient}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { activeIngredient: e.target.value })
                                  }
                                  placeholder="Active ingredient"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">Manufacturer</label>
                                <Input
                                  value={row.manufacturer}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { manufacturer: e.target.value })
                                  }
                                  placeholder="Supplier / Mfg"
                                  className="h-7 text-xs border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">
                                  Total Line Price (ETB)
                                </label>
                                <Input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  value={row.totalLinePrice}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, {
                                      totalLinePrice:
                                        e.target.value === "" ? "" : Number(e.target.value),
                                    })
                                  }
                                  placeholder="Invoice total"
                                  className="h-7 text-xs tabular-nums border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">Barcode</label>
                                <Input
                                  value={row.barcode}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, { barcode: e.target.value })
                                  }
                                  placeholder="EAN / UPC"
                                  className="h-7 text-xs font-mono border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div>
                                <label className="text-[10px] text-slate-400">
                                  Safety Threshold
                                </label>
                                <Input
                                  type="number"
                                  min={0}
                                  value={row.safetyThreshold}
                                  onChange={(e) =>
                                    onUpdateRow(row.tempId, {
                                      safetyThreshold:
                                        e.target.value === "" ? "" : Number(e.target.value),
                                    })
                                  }
                                  placeholder="10"
                                  className="h-7 text-xs tabular-nums border-slate-700 bg-slate-900"
                                />
                              </div>
                              <div className="col-span-2 sm:col-span-2 lg:col-span-5">
                                <label className="text-[10px] text-slate-400">
                                  Raw Extracted Text &amp; Notes
                                </label>
                                <div className="h-7 flex items-center rounded border border-slate-800 bg-slate-900/60 px-2.5 text-[11px] text-slate-400 truncate">
                                  {row.rawExtractedName || "Manual entry"}
                                  {row.notes ? ` — ${row.notes}` : ""}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
