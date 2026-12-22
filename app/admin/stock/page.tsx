"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { normalizeSareeId, formatINR } from "@/lib/format";

/** Inventory row shape used by the stock list and edit controls. */
type Saree = {
  id: string;
  name: string;
  fabric: string;
  color_design: string | null;
  price: number;
  image_url: string | null;
  status: "available" | "reserved" | "sold" | "damaged";
  is_published: boolean;
};

const FABRICS = ["Pure Cotton", "Georgette", "Chiffon", "Crepe", "Linen Cotton"];

/** Provides searchable, paginated inventory and saree creation controls. */
export default function StockPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  const [rows, setRows] = useState<Saree[]>([]);
  const [filter, setFilter] = useState("Available");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [modal, setModal] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: "", fabric: FABRICS[0], color_design: "", price: "", image_url: "", is_published: false });
  const showAddModal = modal || searchParams.get("add") === "1";

  /** Reloads a 50-row inventory page using the active filter and search. */
  async function load() {
    let query = supabase.from("sarees").select("id,name,fabric,color_design,price,image_url,status,is_published", { count: "exact" });
    if (filter !== "All") query = query.eq("status", filter.toLowerCase());
    if (search.trim()) {
      const normalized = normalizeSareeId(search);
      if (normalized) query = query.or(`id.eq.${normalized},name.ilike.%${search}%,fabric.ilike.%${search}%`);
      else query = query.or(`name.ilike.%${search}%,fabric.ilike.%${search}%`);
    }
    const { data, count: total } = await query.order("id", { ascending: false }).range(page * 50, page * 50 + 49);
    setRows((data || []) as Saree[]);
    setCount(total || 0);
  }

  useEffect(() => { load(); }, [filter, search, page]);

  /** Inserts a new saree and displays the database-generated hang-tag code. */
  async function createSaree(event: React.FormEvent) {
    event.preventDefault();
    setFormError("");
    setSaving(true);
    try {
      const { data, error } = await supabase.from("sarees").insert({
        name: form.name,
        fabric: form.fabric,
        color_design: form.color_design || null,
        price: Number(form.price),
        image_url: form.image_url || null,
        is_published: form.is_published,
      }).select("id").single();
      if (error) {
        setFormError(error.message);
        return;
      }
      if (!data) {
        setFormError("Saree was not created: the database returned no saree ID.");
        return;
      }

      setNewCode(data.id);
      setForm({ name: "", fabric: FABRICS[0], color_design: "", price: "", image_url: "", is_published: false });
      load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not create the saree. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  /** Updates one inventory field, such as status or published state. */
  async function updateSaree(id: string, patch: Partial<Saree>) {
    await supabase.from("sarees").update(patch).eq("id", id);
    load();
  }

  function closeAddModal() {
    setModal(false);
    if (searchParams.get("add") === "1") router.replace("/admin/stock");
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-emerald-950">Inventory</h1>
        <button onClick={() => { setModal(true); setNewCode(""); }} className="rounded-lg bg-emerald-900 px-4 py-2 text-sm font-bold text-white">Add Saree</button>
      </div>
      <div className="mt-4 flex gap-2 overflow-x-auto">
        {["Available", "Sold", "Damaged", "All"].map((tab) => (
          <button key={tab} onClick={() => { setFilter(tab); setPage(0); }} className={`rounded-full px-4 py-2 text-sm font-semibold ${filter === tab ? "bg-emerald-900 text-white" : "border bg-white"}`}>{tab}</button>
        ))}
      </div>
      <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder="Search ID, name or fabric" className="mt-3 w-full rounded-lg border bg-white px-3 py-3" />
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((item) => (
          <article key={item.id} className="rounded-xl border bg-white p-3">
            <div className="flex gap-3">
              {item.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.image_url} alt={item.name} className="h-24 w-20 rounded-lg object-cover" />
              ) : <div className="h-24 w-20 rounded-lg bg-stone-100" />}
              <div className="min-w-0 flex-1">
                <p className="font-bold">{item.id}</p>
                <p className="truncate text-sm">{item.name}</p>
                <p className="text-xs text-stone-500">{item.fabric}</p>
                <p className="mt-1 font-semibold">{formatINR(Number(item.price))}</p>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <select value={item.status} onChange={(e) => updateSaree(item.id, { status: e.target.value as Saree["status"] })} className="rounded-lg border px-2 py-2 text-sm">
                {["available", "reserved", "sold", "damaged"].map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
              <label className="flex items-center justify-end gap-2 text-sm"><input type="checkbox" checked={item.is_published} onChange={(e) => updateSaree(item.id, { is_published: e.target.checked })} /> Published</label>
            </div>
          </article>
        ))}
      </div>
      <div className="mt-5 flex justify-between">
        <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40">Previous</button>
        <span className="text-sm text-stone-500">{count ? `${page * 50 + 1}-${Math.min((page + 1) * 50, count)} of ${count}` : "0 items"}</span>
        <button disabled={(page + 1) * 50 >= count} onClick={() => setPage((p) => p + 1)} className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40">Next</button>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <form onSubmit={createSaree} className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-center justify-between"><h2 className="text-lg font-bold">Add Saree</h2><button type="button" onClick={closeAddModal}>Close</button></div>
            {newCode && <div className="mt-4 rounded-lg bg-emerald-50 p-4 text-center"><p className="text-sm">Hang-tag code</p><p className="text-2xl font-bold text-emerald-900">{newCode}</p></div>}
            <label className="mt-4 block text-sm font-medium">Name</label><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Fabric</label><select value={form.fabric} onChange={(e) => setForm({ ...form, fabric: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2">{FABRICS.map((fabric) => <option key={fabric}>{fabric}</option>)}</select>
            <label className="mt-3 block text-sm font-medium">Color / Design</label><input value={form.color_design} onChange={(e) => setForm({ ...form, color_design: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Price</label><input required type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Image URL (optional)</label><input type="url" placeholder="Leave blank if unavailable" value={form.image_url} onChange={(e) => setForm({ ...form, image_url: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-4 flex items-center gap-2"><input type="checkbox" checked={form.is_published} onChange={(e) => setForm({ ...form, is_published: e.target.checked })} /> Publish to future store</label>
            {formError && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{formError}</p>}
            <button type="submit" disabled={saving} className="mt-5 w-full cursor-pointer rounded-lg bg-emerald-900 py-3 font-bold text-white hover:bg-emerald-950 disabled:cursor-not-allowed disabled:opacity-60">
              {saving ? "Creating..." : "Create Saree"}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}
