"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatINR, isValidSareeId, normalizeSareeId, sareeIdCandidates } from "@/lib/format";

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
const SAREE_IMAGE_BUCKET = "saree-images";
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Provides searchable, paginated inventory and saree creation controls. */
export default function StockPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState<Saree[]>([]);
  const [filter, setFilter] = useState("Available");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [modal, setModal] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState("");
  const previewUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [form, setForm] = useState({ id: "", name: "", fabric: FABRICS[0], color_design: "", price: "", image_url: "", is_published: false });
  const showAddModal = modal || searchParams.get("add") === "1";

  /** Reloads a 50-row inventory page using the active filter and search. */
  const load = useCallback(async () => {
    let query = supabase.from("sarees").select("id,name,fabric,color_design,price,image_url,status,is_published", { count: "exact" });
    if (filter !== "All") query = query.eq("status", filter.toLowerCase());
    if (search.trim()) {
      const idFilters = sareeIdCandidates(search).map((id) => `id.eq.${id}`);
      query = query.or([...idFilters, `name.ilike.%${search.trim()}%`, `fabric.ilike.%${search.trim()}%`].join(","));
    }
    const { data, count: total } = await query.order("id", { ascending: false }).range(page * 50, page * 50 + 49);
    return { rows: (data || []) as Saree[], count: total || 0 };
  }, [filter, page, search, supabase]);

  const refresh = useCallback(() => {
    void load().then(({ rows: updatedRows, count: updatedCount }) => {
      setRows(updatedRows);
      setCount(updatedCount);
    });
  }, [load]);

  useEffect(() => {
    let active = true;
    void load().then(({ rows: loadedRows, count: loadedCount }) => {
      if (active) {
        setRows(loadedRows);
        setCount(loadedCount);
      }
    });
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    if (!cameraOpen) return;
    let active = true;
    let stream: MediaStream | null = null;
    const video = videoRef.current;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("This browser cannot access a camera. Use Choose Photo instead.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (video) video.srcObject = stream;
      } catch (error) {
        if (active) {
          setCameraError(error instanceof Error ? error.message : "Could not open the camera.");
        }
      }
    }

    void startCamera();
    return () => {
      active = false;
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
    };
  }, [cameraOpen]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  function chooseImage(file: File | undefined) {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      setFormError("Choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      setFormError("Image must be 5 MB or smaller.");
      return;
    }
    setFormError("");
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = URL.createObjectURL(file);
    setImageFile(file);
    setImagePreview(previewUrlRef.current);
    setForm((current) => ({ ...current, image_url: "" }));
  }

  function removeSelectedImage() {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setImageFile(null);
    setImagePreview(form.image_url);
  }

  function captureImage() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError("The camera is not ready yet. Please wait and try again.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      setCameraError("Could not capture the camera image. Please try again.");
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        setCameraError("Could not create the camera image. Please try again.");
        return;
      }
      chooseImage(new File([blob], `saree-${Date.now()}.jpg`, { type: "image/jpeg" }));
      setCameraOpen(false);
    }, "image/jpeg", 0.9);
  }

  /** Creates a saree with its custom hang-tag code and optional uploaded photo. */
  async function createSaree(event: React.FormEvent) {
    event.preventDefault();
    setFormError("");
    const customCode = normalizeSareeId(form.id);
    if (!isValidSareeId(customCode)) {
      setFormError("Use a code containing letters, numbers, periods, hyphens, or underscores.");
      return;
    }
    setSaving(true);
    let uploadedPath: string | null = null;
    try {
      let imageUrl = form.image_url.trim() || null;
      if (imageFile) {
        const extension = imageFile.type === "image/png" ? "png" : imageFile.type === "image/webp" ? "webp" : "jpg";
        const path = `sarees/${crypto.randomUUID()}.${extension}`;
        const { data: uploaded, error: uploadError } = await supabase.storage
          .from(SAREE_IMAGE_BUCKET)
          .upload(path, imageFile, { contentType: imageFile.type, upsert: false });
        if (uploadError) {
          setFormError(`Photo upload failed: ${uploadError.message}`);
          return;
        }
        uploadedPath = uploaded.path;
        imageUrl = supabase.storage.from(SAREE_IMAGE_BUCKET).getPublicUrl(uploaded.path).data.publicUrl;
      }

      const { data, error } = await supabase.from("sarees").insert({
        id: customCode,
        name: form.name,
        fabric: form.fabric,
        color_design: form.color_design || null,
        price: Number(form.price),
        image_url: imageUrl,
        is_published: form.is_published,
      }).select("id").single();
      if (error) {
        if (uploadedPath) {
          const { error: cleanupError } = await supabase.storage.from(SAREE_IMAGE_BUCKET).remove([uploadedPath]);
          setFormError(cleanupError
            ? `${error.message} The uploaded photo could not be removed: ${cleanupError.message}`
            : error.message);
        } else {
          setFormError(error.message);
        }
        return;
      }
      if (!data) {
        let message = "Saree was not created: the database returned no saree ID.";
        if (uploadedPath) {
          const { error: cleanupError } = await supabase.storage.from(SAREE_IMAGE_BUCKET).remove([uploadedPath]);
          if (cleanupError) message += ` The uploaded photo could not be removed: ${cleanupError.message}`;
        }
        setFormError(message);
        return;
      }

      setNewCode(data.id);
      removeSelectedImage();
      setForm({ id: "", name: "", fabric: FABRICS[0], color_design: "", price: "", image_url: "", is_published: false });
      setImagePreview("");
      refresh();
    } catch (error) {
      let message = error instanceof Error ? error.message : "Could not create the saree. Please try again.";
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage.from(SAREE_IMAGE_BUCKET).remove([uploadedPath]);
        if (cleanupError) message += ` The uploaded photo could not be removed: ${cleanupError.message}`;
      }
      setFormError(message);
    } finally {
      setSaving(false);
    }
  }

  /** Updates one inventory field, such as status or published state. */
  async function updateSaree(id: string, patch: Partial<Saree>) {
    await supabase.from("sarees").update(patch).eq("id", id);
    refresh();
  }

  function closeAddModal() {
    setModal(false);
    setCameraOpen(false);
    setCameraReady(false);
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
            <label className="mt-4 block text-sm font-medium">Custom saree code</label>
            <input required value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} placeholder="e.g. BP-2026-001 or 001" className="mt-1 w-full rounded-lg border px-3 py-2 uppercase" />
            <p className="mt-1 text-xs text-stone-600">Enter your own code. It is saved in uppercase without adding a prefix or number.</p>
            <label className="mt-4 block text-sm font-medium">Name</label><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Fabric</label><select value={form.fabric} onChange={(e) => setForm({ ...form, fabric: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2">{FABRICS.map((fabric) => <option key={fabric}>{fabric}</option>)}</select>
            <label className="mt-3 block text-sm font-medium">Color / Design</label><input value={form.color_design} onChange={(e) => setForm({ ...form, color_design: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-3 block text-sm font-medium">Price</label><input required type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <label className="mt-4 block text-sm font-medium">Saree photo (optional)</label>
            {imagePreview && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={imagePreview} alt="Saree photo preview" className="mt-2 h-48 w-full rounded-lg bg-stone-100 object-contain" />
            )}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => { setCameraError(""); setCameraReady(false); setCameraOpen(true); }} className="rounded-lg border px-3 py-2 text-sm font-semibold">Open Camera</button>
              <label className="cursor-pointer rounded-lg border px-3 py-2 text-center text-sm font-semibold">
                Choose Photo
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  capture="environment"
                  className="sr-only"
                  onChange={(e) => {
                    chooseImage(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            {imageFile && <button type="button" onClick={removeSelectedImage} className="mt-2 text-xs font-semibold text-red-700 underline">Remove selected photo</button>}
            <label className="mt-3 block text-sm font-medium">Or use an image URL</label>
            <input type="url" placeholder="Optional image URL" value={form.image_url} onChange={(e) => { removeSelectedImage(); setForm({ ...form, image_url: e.target.value }); setImagePreview(e.target.value); }} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <p className="mt-1 text-xs text-stone-600">Photos are uploaded to the saree-images storage bucket. JPEG, PNG, or WebP up to 5 MB.</p>
            <label className="mt-4 flex items-center gap-2"><input type="checkbox" checked={form.is_published} onChange={(e) => setForm({ ...form, is_published: e.target.checked })} /> Publish to future store</label>
            {formError && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{formError}</p>}
            <button type="submit" disabled={saving} className="mt-5 w-full cursor-pointer rounded-lg bg-emerald-900 py-3 font-bold text-white hover:bg-emerald-950 disabled:cursor-not-allowed disabled:opacity-60">
              {saving ? "Creating..." : "Create Saree"}
            </button>
          </form>
        </div>
      )}
      {cameraOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div role="dialog" aria-modal="true" aria-label="Take saree photo" className="w-full max-w-xl rounded-2xl bg-white p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Take saree photo</h2>
              <button type="button" onClick={() => { setCameraOpen(false); setCameraReady(false); }} className="rounded-lg border px-3 py-2 text-sm font-semibold">Close</button>
            </div>
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              onCanPlay={() => setCameraReady(true)}
              className="mt-3 aspect-video w-full rounded-lg bg-black object-contain"
            />
            {cameraError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{cameraError}</p>}
            <p className="mt-2 text-xs text-stone-600">Allow camera access in your browser when prompted.</p>
            <button type="button" onClick={captureImage} disabled={!cameraReady} className="mt-3 w-full rounded-lg bg-emerald-900 py-3 font-bold text-white disabled:opacity-50">Capture Photo</button>
          </div>
        </div>
      )}
    </main>
  );
}
