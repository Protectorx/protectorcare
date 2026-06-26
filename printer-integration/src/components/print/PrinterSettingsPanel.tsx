import { useEffect, useState } from "react";
import { Printer, Plus, Pencil, Trash2, Star, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PaperSize = "A4" | "A3" | "Letter" | "Legal";

interface PrinterSetting {
  id: string;
  display_name: string;
  location: string | null;
  paper_size: PaperSize;
  is_default: boolean;
  tenant_id: string | null;
  created_at: string;
}

type PrinterFormData = Omit<PrinterSetting, "id" | "tenant_id" | "created_at">;

const PAPER_SIZES: PaperSize[] = ["A4", "A3", "Letter", "Legal"];

const EMPTY_FORM: PrinterFormData = {
  display_name: "",
  location: "",
  paper_size: "A4",
  is_default: false,
};

// ---------------------------------------------------------------------------
// Form Dialog
// ---------------------------------------------------------------------------

interface PrinterFormDialogProps {
  open: boolean;
  initial: PrinterFormData;
  onSave: (data: PrinterFormData) => Promise<void>;
  onClose: () => void;
  saving: boolean;
  mode: "add" | "edit";
}

function PrinterFormDialog({
  open,
  initial,
  onSave,
  onClose,
  saving,
  mode,
}: PrinterFormDialogProps) {
  const [form, setForm] = useState<PrinterFormData>(initial);

  // Reset when dialog opens
  useEffect(() => {
    if (open) setForm(initial);
  }, [open, initial]);

  const set = (key: keyof PrinterFormData, value: unknown) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "add" ? "Add Printer" : "Edit Printer"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          {/* Display name */}
          <div className="grid gap-1.5">
            <Label htmlFor="printer-name">Printer name *</Label>
            <Input
              id="printer-name"
              placeholder="e.g. Reception Printer"
              value={form.display_name}
              onChange={(e) => set("display_name", e.target.value)}
            />
          </div>

          {/* Location */}
          <div className="grid gap-1.5">
            <Label htmlFor="printer-location">Location</Label>
            <Input
              id="printer-location"
              placeholder="e.g. Level 2, Admin Office"
              value={form.location ?? ""}
              onChange={(e) => set("location", e.target.value)}
            />
          </div>

          {/* Paper size */}
          <div className="grid gap-1.5">
            <Label htmlFor="paper-size">Default paper size</Label>
            <Select
              value={form.paper_size}
              onValueChange={(v) => set("paper_size", v as PaperSize)}
            >
              <SelectTrigger id="paper-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAPER_SIZES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Default toggle */}
          <div className="flex items-center gap-2">
            <input
              id="is-default"
              type="checkbox"
              checked={form.is_default}
              onChange={(e) => set("is_default", e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <Label htmlFor="is-default" className="cursor-pointer">
              Set as default printer
            </Label>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            onClick={() => onSave(form)}
            disabled={saving || !form.display_name.trim()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Main Panel
// ---------------------------------------------------------------------------

export function PrinterSettingsPanel() {
  const [printers, setPrinters] = useState<PrinterSetting[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<"add" | "edit">("add");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formInitial, setFormInitial] = useState<PrinterFormData>(EMPTY_FORM);

  // ── Fetch ─────────────────────────────────────────────────────────────────

  const fetchPrinters = async () => {
    setLoadingList(true);
    try {
      const { data, error } = await supabase
        .from("tenant_printer_settings")
        .select("*")
        .order("is_default", { ascending: false })
        .order("display_name");

      if (error) throw error;
      setPrinters((data ?? []) as PrinterSetting[]);
    } catch (err) {
      toast.error("Failed to load printers", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void fetchPrinters();
  }, []);

  // ── Open dialogs ──────────────────────────────────────────────────────────

  const openAdd = () => {
    setDialogMode("add");
    setEditingId(null);
    setFormInitial(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (printer: PrinterSetting) => {
    setDialogMode("edit");
    setEditingId(printer.id);
    setFormInitial({
      display_name: printer.display_name,
      location: printer.location ?? "",
      paper_size: printer.paper_size,
      is_default: printer.is_default,
    });
    setDialogOpen(true);
  };

  // ── Save ──────────────────────────────────────────────────────────────────

  const handleSave = async (data: PrinterFormData) => {
    setSaving(true);
    try {
      // If new default, clear existing default first
      if (data.is_default) {
        await supabase
          .from("tenant_printer_settings")
          .update({ is_default: false })
          .neq("id", editingId ?? "00000000-0000-0000-0000-000000000000");
      }

      if (dialogMode === "add") {
        const { error } = await supabase
          .from("tenant_printer_settings")
          .insert({ ...data, location: data.location || null });
        if (error) throw error;
        toast.success("Printer added");
      } else {
        const { error } = await supabase
          .from("tenant_printer_settings")
          .update({ ...data, location: data.location || null })
          .eq("id", editingId!);
        if (error) throw error;
        toast.success("Printer updated");
      }

      setDialogOpen(false);
      await fetchPrinters();
    } catch (err) {
      toast.error("Save failed", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  // ── Delete ─────────────────────────────────────────────────────────────────

  const handleDelete = async (id: string) => {
    setDeleting(id);
    try {
      const { error } = await supabase
        .from("tenant_printer_settings")
        .delete()
        .eq("id", id);
      if (error) throw error;
      toast.success("Printer removed");
      setPrinters((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      toast.error("Delete failed", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDeleting(null);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Printer className="h-5 w-5 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Printer Settings</h2>
        </div>
        <Button size="sm" onClick={openAdd} className="gap-2">
          <Plus className="h-4 w-4" />
          Add Printer
        </Button>
      </div>

      {/* Info banner */}
      <div className="flex gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
        <Info className="h-4 w-4 shrink-0 mt-0.5" />
        <p>
          Network printers configured in your operating system automatically appear in
          the print dialog. Add printer names here to keep track of your office printers
          and their locations.
        </p>
      </div>

      {/* Table */}
      {loadingList ? (
        <div className="text-sm text-muted-foreground py-8 text-center">
          Loading printers…
        </div>
      ) : printers.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <Printer className="mx-auto h-8 w-8 text-muted-foreground mb-3" />
          <p className="text-sm font-medium text-muted-foreground">No printers added yet</p>
          <p className="text-xs text-muted-foreground mt-1">
            Click &ldquo;Add Printer&rdquo; to register an office printer.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Paper</TableHead>
                <TableHead className="w-20 text-center">Default</TableHead>
                <TableHead className="w-24 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {printers.map((printer) => (
                <TableRow key={printer.id}>
                  <TableCell className="font-medium">{printer.display_name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {printer.location ?? "—"}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{printer.paper_size}</Badge>
                  </TableCell>
                  <TableCell className="text-center">
                    {printer.is_default && (
                      <Star className="h-4 w-4 text-yellow-500 fill-yellow-400 mx-auto" />
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => openEdit(printer)}
                        aria-label="Edit printer"
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleDelete(printer.id)}
                        disabled={deleting === printer.id}
                        aria-label="Delete printer"
                        className="text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Add / Edit Dialog */}
      <PrinterFormDialog
        open={dialogOpen}
        initial={formInitial}
        onSave={handleSave}
        onClose={() => setDialogOpen(false)}
        saving={saving}
        mode={dialogMode}
      />
    </div>
  );
}

export default PrinterSettingsPanel;
