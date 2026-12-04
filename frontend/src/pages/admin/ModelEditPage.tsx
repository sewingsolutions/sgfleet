import { useState, useMemo, useCallback } from "react";
import { Clock, X, ChevronDown, AlertTriangle, AlertCircle, ExternalLink, ChevronLeft } from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Model, LocalModel, DockerImagesResponse } from "../../api/types";
import { useToast } from "../../hooks/useToast";
import { buildModelPayload } from "../../services/modelActions";
import {
  parseFlags,
  canonicalEnvText,
  envPairsToObj,
  envTextToPairs,
  flagsText,
  flagsTextToPairs,
  flagsValText,
  type EnvVar,
  type FlagPair,
} from "../../utils/flags";
import {
  SGLANG_FLAGS,
  SGLANG_FLAG_CATEGORIES,
  CONTEXT_LENGTH_PRESETS,
  MAX_OUTPUT_LENGTH_PRESETS,
} from "../../utils/sglangFlags";

// ─── Constants ──────────────────────────────────────────────────────────────

const inputCls =
  "w-full px-3 py-2 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded text-gray-900 dark:text-white focus:border-indigo-500 focus:outline-none text-sm";

const labelCls = "text-xs text-gray-500 dark:text-gray-400 block mb-1";

function FieldHistoryDropdown({
  modelId,
  field,
  currentText,
  onSelect,
  toText = _historyText,
}: {
  modelId: string;
  field: string;
  currentText: string;
  onSelect: (val: string) => void;
  toText?: (val: unknown) => string;
}) {
  const [open, setOpen] = useState(false);
  const { data: history = [] } = useQuery({
    queryKey: ["field-history", modelId, field],
    queryFn: () => api.getFieldHistory(modelId, field),
    enabled: !!modelId,
  });

  const entries = useMemo(() => {
    const seen = new Set<string>();
    return history.filter((e) => {
      const txt = toText(e.value);
      if (seen.has(txt)) return false;
      seen.add(txt);
      return true;
    });
  }, [history, toText]);

  if (entries.length === 0) return null;

  const currentVersion = entries[entries.length - 1].version;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-[11px] text-gray-400 dark:text-gray-500 hover:text-indigo-500 dark:hover:text-indigo-400 transition cursor-pointer ml-1 flex items-center gap-0.5"
        title="Field history"
      >
        <Clock className="w-3.5 h-3.5 inline" />
        <span className="font-medium">v{currentVersion}</span>
      </button>
      {open && (
        <div className="absolute left-0 z-40 mt-1 w-64 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded shadow-lg max-h-48 overflow-y-auto">
          <div className="px-3 py-1.5 text-[11px] font-medium text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-slate-700">
            Previous values for {field}
          </div>
          {entries.map((e, i) => {
            const txt = toText(e.value);
            const isCurrent = txt === currentText;
            return (
              <button
                key={i}
                type="button"
                disabled={isCurrent}
                onClick={() => {
                  onSelect(txt);
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-1.5 text-xs truncate transition ${
                  isCurrent
                    ? "text-gray-400 dark:text-gray-600 cursor-default"
                    : "text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700"
                }`}
                title={txt}
              >
                {txt} <span className="text-[10px] text-gray-400">v{e.version}</span>
                {isCurrent && <span className="text-[10px] text-indigo-500 ml-1">(current)</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function _historyText(val: unknown): string {
  if (val === null || val === undefined) return "(null)";
  if (typeof val === "number") return val.toString();
  if (typeof val === "boolean") return val.toString();
  if (typeof val === "string") return val;
  return JSON.stringify(val);
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function SelectInput({
  label,
  children,
  value,
  onChange,
}: {
  label: string;
  children: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <label className={labelCls}>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {children}
      </select>
    </div>
  );
}

function KeyValueEditor({
  items,
  onChange,
  label,
  placeholderKey,
  placeholderValue,
  addLabel,
  helpText,
  historySlot,
}: {
  items: EnvVar[] | FlagPair[];
  onChange: (items: EnvVar[] | FlagPair[]) => void;
  label: string;
  placeholderKey: string;
  placeholderValue: string;
  addLabel: string;
  helpText?: React.ReactNode;
  historySlot?: React.ReactNode;
}) {
  const add = useCallback(() => onChange([...items, { key: "", value: "" }]), [items, onChange]);
  const remove = useCallback((i: number) => onChange(items.filter((_, idx) => idx !== i)), [items, onChange]);
  const update = useCallback(
    (i: number, field: "key" | "value", val: string) =>
      onChange(items.map((e, idx) => (idx === i ? { ...e, [field]: val } : e))),
    [items, onChange],
  );

  return (
    <div className="col-span-3">
      <div className="flex items-center gap-1">
        <label className={labelCls}>{label}</label>
        {historySlot}
      </div>
      {helpText && <p className="text-[11px] text-gray-400 dark:text-gray-500 mb-2">{helpText}</p>}
      <div className="space-y-2">
        {items.map((item, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              type="text"
              placeholder={placeholderKey}
              value={item.key}
              onChange={(e) => update(i, "key", e.target.value)}
              className={`${inputCls} flex-1 ${label === "Command Flags" ? "font-mono" : ""}`}
            />
            <input
              type="text"
              placeholder={placeholderValue}
              value={item.value}
              onChange={(e) => update(i, "value", e.target.value)}
              className={`${inputCls} flex-1 ${label === "Command Flags" ? "font-mono" : ""}`}
            />
            <button
              type="button"
              onClick={() => remove(i)}
              className="p-1 text-gray-400 hover:text-red-500 transition shrink-0"
              aria-label="Remove"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={add}
          className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 transition"
        >
          + {addLabel}
        </button>
      </div>
    </div>
  );
}

function FlagCategorySection({
  category,
  onSelect,
}: {
  category: string;
  onSelect: (flag: { name: string; type: string; defaultValue?: string; options?: string[] }) => void;
}) {
  const [open, setOpen] = useState(false);
  const flags = useMemo(() => SGLANG_FLAGS.filter((f) => f.category === category), [category]);

  return (
    <div className="border border-gray-200 dark:border-slate-700 rounded">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700 transition"
      >
        <span className="font-medium">{category}</span>
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-gray-400 dark:text-gray-500 bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">
            {flags.length}
          </span>
          <ChevronDown className={`w-4 h-4 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && (
        <div className="px-3 pb-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
          {flags.map((f) => (
            <button
              key={f.name}
              type="button"
              onClick={() => {
                onSelect(f);
                setOpen(false);
              }}
              className="text-left px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-slate-700 text-xs text-gray-700 dark:text-gray-300 flex items-start gap-2 transition"
              title={f.description}
            >
              <code className="shrink-0 text-indigo-600 dark:text-indigo-400 font-mono">{f.name}</code>
              <span className="text-gray-500 dark:text-gray-400">{f.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Form state hook ────────────────────────────────────────────────────────

function useModelForm(model: Model | null) {
  const [modelId, setModelId] = useState(model?.model_id || "");
  const [name, setName] = useState(model?.name || "");
  const [image, setImage] = useState(model?.image || "lmsysorg/sglang:v0.5.16");
  const [modelPath, setModelPath] = useState(model?.model_path || "");
  const [contextLength, setContextLength] = useState(model?.context_length?.toString() || "");
  const [maxOutputLength, setMaxOutputLength] = useState(model?.max_output_length?.toString() || "");
  const [port, setPort] = useState(model?.port?.toString() || "30000");
  const [containerName, setContainerName] = useState(model?.container_name || "");
  const [containerAlias, setContainerAlias] = useState(model?.container_alias || "");
  const [modelAlias, setModelAlias] = useState(model?.model_alias || "sgfleet-api-model");
  const [gracePeriod, setGracePeriod] = useState(model?.grace_period?.toString() || "10");
  const [gpu, setGpu] = useState(model?.gpu || "auto");
  const [envVars, setEnvVars] = useState<EnvVar[]>(
    model?.environment && Object.keys(model.environment).length > 0
      ? Object.entries(model.environment).map(([k, v]) => ({ key: k, value: v }))
      : [{ key: "", value: "" }],
  );
  const [commandFlags, setCommandFlags] = useState<FlagPair[]>(parseFlags(model?.command_flags));
  const [crashDiagnostics, setCrashDiagnostics] = useState(model?.crash_diagnostics ?? false);
  const [saving, setSaving] = useState(false);

  const buildPayload = useCallback(() => {
    return buildModelPayload({
      modelId,
      name,
      image,
      modelPath,
      contextLength,
      maxOutputLength,
      port,
      containerName,
      containerAlias,
      modelAlias,
      gracePeriod,
      gpu,
      envVars,
      commandFlags,
      crashDiagnostics,
    });
  }, [
    modelId,
    name,
    image,
    modelPath,
    contextLength,
    maxOutputLength,
    port,
    containerName,
    containerAlias,
    modelAlias,
    gracePeriod,
    gpu,
    envVars,
    commandFlags,
    crashDiagnostics,
  ]);

  return {
    modelId,
    setModelId,
    name,
    setName,
    image,
    setImage,
    modelPath,
    setModelPath,
    contextLength,
    setContextLength,
    maxOutputLength,
    setMaxOutputLength,
    port,
    setPort,
    containerName,
    setContainerName,
    containerAlias,
    setContainerAlias,
    modelAlias,
    setModelAlias,
    gracePeriod,
    setGracePeriod,
    gpu,
    setGpu,
    envVars,
    setEnvVars,
    commandFlags,
    setCommandFlags,
    crashDiagnostics,
    setCrashDiagnostics,
    saving,
    setSaving,
    buildPayload,
  };
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function ModelEditPage() {
  const { modelId } = useParams<{ modelId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const showToast = useToast();
  const isNew = !modelId;
  const duplicateFrom = (location.state as { duplicateFrom?: string } | null)?.duplicateFrom;
  const [restartModal, setRestartModal] = useState<{ modelId: string; pending: boolean } | null>(null);

  const { data: existingModels = [], isPending: modelsPending } = useQuery({
    queryKey: ["models"],
    queryFn: api.listModels,
  });

  const model = useMemo(() => {
    if (!isNew) return existingModels.find((m) => m.model_id === modelId) || null;
    if (duplicateFrom) {
      const src = existingModels.find((m) => m.model_id === duplicateFrom);
      if (src) return { ...src, model_id: "", name: `${src.name} (copy)`, container_name: "", container_alias: "" };
    }
    return null;
  }, [existingModels, modelId, isNew, duplicateFrom]);

  const modelLoaded = !modelsPending;

  const { mutateAsync: restartModel } = useMutation({
    mutationFn: (id: string) => api.restartModel(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["models"] });
      showToast("Model restarted");
    },
    onError: (e: Error) => showToast(e.message),
  });

  const { mutateAsync: createModel } = useMutation({
    mutationFn: (data: Partial<Model>) => api.createModel(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["models"] });
      showToast("Model created");
    },
    onError: (e: Error) => showToast(e.message),
  });

  const { mutateAsync: updateModel } = useMutation({
    mutationFn: (vars: { id: string; data: Partial<Model> }) => api.updateModel(vars.id, vars.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["models"] });
      showToast("Model updated");
    },
    onError: (e: Error) => showToast(e.message),
  });

  if (!modelLoaded) return <div className="py-8 text-center text-gray-500 dark:text-gray-400">Loading model...</div>;
  if (!isNew && !model)
    return <div className="py-8 text-center text-red-500">Model &quot;{modelId}&quot; not found.</div>;

  return (
    <>
      <ModelEditForm
        model={model}
        isNew={isNew}
        existingModels={existingModels}
        onSubmit={async (data) => {
          let pending = false;
          if (isNew) {
            await createModel(data);
          } else if (model) {
            const res = await updateModel({ id: model.model_id, data });
            pending = res.pending_restart;
          }
          if (!isNew && pending && model) {
            setRestartModal({ modelId: model.model_id, pending: true });
          } else {
            navigate("/admin/models");
          }
        }}
        onCancel={() => navigate("/admin/models")}
      />
      {restartModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          onClick={() => {
            setRestartModal(null);
            navigate("/admin/models");
          }}
        >
          <div
            className="bg-white dark:bg-slate-800 rounded-lg border border-gray-200 dark:border-slate-700 w-full max-w-md mx-4 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-gray-900 dark:text-white">Restart container?</h3>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  Config changes saved. Restart the container to apply them, or defer and continue running the current
                  config.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRestartModal(null);
                  navigate("/admin/models");
                }}
                className="px-4 py-2 text-sm rounded bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-600 text-gray-700 dark:text-gray-300 transition"
              >
                Later
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await restartModel(restartModal.modelId);
                  } catch (e) {
                    showToast(`Restart failed: ${(e as Error).message}`);
                    return;
                  }
                  setRestartModal(null);
                  navigate("/admin/models");
                }}
                className="px-4 py-2 text-sm rounded bg-indigo-600 hover:bg-indigo-700 text-white font-medium transition"
              >
                Restart Now
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ─── Form ───────────────────────────────────────────────────────────────────

function ModelEditForm({
  model,
  isNew,
  existingModels,
  onSubmit,
  onCancel,
}: {
  model: Model | null;
  isNew: boolean;
  existingModels: Model[];
  onSubmit: (data: Partial<Model>) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useModelForm(model);
  const showToast = useToast();
  const showStep2 = !isNew || form.modelPath;

  const { data: localModels = [] } = useQuery({ queryKey: ["local-models"], queryFn: api.listLocalModels });
  const { data: dockerData } = useQuery<DockerImagesResponse>({
    queryKey: ["docker-images"],
    queryFn: api.getDockerImages,
  });
  const dockerImages = useMemo(() => dockerData?.images || [], [dockerData]);
  const { data: gpuData } = useQuery({ queryKey: ["gpus"], queryFn: api.getGPUs });
  const gpus = useMemo(() => gpuData?.gpus || [], [gpuData]);

  const selectedDockerTag = useMemo(() => {
    if (!isNew || !form.image) return "";
    const idx = form.image.lastIndexOf(":");
    return idx >= 0 ? form.image.slice(idx + 1) : form.image;
  }, [form.image, isNew]);
  const selectedLocalModel = useMemo(() => (isNew && form.modelPath ? form.modelPath : ""), [form.modelPath, isNew]);

  const handleDockerSelect = useCallback(
    (tag: string) => {
      if (tag === "__custom__") return;
      form.setImage(`lmsysorg/sglang:${tag}`);
    },
    [form],
  );

  const handleLocalModelSelect = useCallback(
    (lm: LocalModel) => {
      form.setModelPath(lm.container_path);
      form.setModelId(
        lm.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, "") || lm.name,
      );
      form.setName(lm.name);
      if (!form.containerName)
        form.setContainerName(
          `sgfleet-${lm.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/(^-|-$)/g, "")}`,
        );
      if (!form.containerAlias)
        form.setContainerAlias(
          `sgfleet-${lm.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/(^-|-$)/g, "")}`,
        );
    },
    [form],
  );

  const handleFlagPick = useCallback(
    (flag: { name: string; type: string; defaultValue?: string }) => {
      const current = form.commandFlags;
      if (current.length === 1 && !current[0].key && !current[0].value) {
        form.setCommandFlags([{ key: flag.name, value: flag.defaultValue || "" }]);
      } else {
        form.setCommandFlags([...current, { key: flag.name, value: flag.defaultValue || "" }]);
      }
    },
    [form],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.modelId || !form.name || !form.image || !form.modelPath) return;
    const conflict = existingModels.find(
      (m) => m.name.trim().toLowerCase() === form.name.trim().toLowerCase() && m.model_id !== (model?.model_id || ""),
    );
    if (conflict) {
      showToast(`A model with the name "${form.name}" already exists.`);
      return;
    }
    form.setSaving(true);
    try {
      await onSubmit(form.buildPayload());
    } finally {
      form.setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader isNew={isNew} modelName={model?.name || model?.model_id} />
      <form
        onSubmit={handleSubmit}
        className="bg-gray-50 dark:bg-slate-800 rounded-lg border border-gray-200 dark:border-slate-700 p-4"
      >
        <div className="grid grid-cols-3 gap-4">
          {/* Source selection (Step 1 for new models) */}
          <SelectInput label="Docker Image" value={selectedDockerTag} onChange={handleDockerSelect}>
            <option value="">— pick image —</option>
            {dockerImages.map((img) => (
              <option key={img} value={img}>
                {img}
              </option>
            ))}
            <option value="__custom__">⬇ Custom input below</option>
          </SelectInput>
          <div>
            <label className={labelCls}>Docker Image (manual)</label>
            <input
              type="text"
              value={form.image}
              onChange={(e) => form.setImage(e.target.value)}
              className={inputCls}
              required
            />
          </div>

          <SelectInput
            label="Local Model"
            value={selectedLocalModel}
            onChange={(v) => {
              const lm = localModels.find((m) => m.container_path === v);
              if (lm) handleLocalModelSelect(lm);
            }}
          >
            <option value="">— pick model —</option>
            {localModels.map((lm) => (
              <option key={lm.container_path} value={lm.container_path}>
                {lm.name} ({lm.size_gb.toFixed(1)} GB)
              </option>
            ))}
            <option value="__custom__">⬇ Custom path below</option>
          </SelectInput>
          <div>
            <label className={labelCls}>Model Path</label>
            <input
              type="text"
              value={form.modelPath}
              onChange={(e) => form.setModelPath(e.target.value)}
              className={inputCls}
              required
              placeholder="/models/your-model"
            />
          </div>

          {isNew && !showStep2 && (
            <div className="col-span-3 flex items-center gap-2 text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded p-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              Select a Docker image and local model path to continue. The remaining fields will appear below.
            </div>
          )}

          {/* Step 2 fields (always visible in edit mode, conditional in new mode) */}
          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <label className={labelCls}>
              Model ID <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={form.modelId}
              onChange={(e) => form.setModelId(e.target.value)}
              className={inputCls}
              required
              readOnly={!isNew}
              disabled={!isNew}
            />
          </div>
          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>
                Name <span className="text-red-500">*</span>
              </label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="name"
                currentText={form.name}
                onSelect={(v) => form.setName(v)}
              />
            </div>
            <input
              type="text"
              value={form.name}
              onChange={(e) => form.setName(e.target.value)}
              className={inputCls}
              required
            />
          </div>

          {(!isNew || showStep2) && (
            <div>
              <div className="flex items-center gap-1">
                <label className={labelCls}>Context Length</label>
                <FieldHistoryDropdown
                  modelId={model?.model_id || ""}
                  field="context_length"
                  currentText={form.contextLength}
                  onSelect={(v) => form.setContextLength(v)}
                />
              </div>
              <select
                value={form.contextLength}
                onChange={(e) => form.setContextLength(e.target.value)}
                className={inputCls}
              >
                <option value="">auto</option>
                {CONTEXT_LENGTH_PRESETS.map((p) => (
                  <option key={p.value} value={p.value.toString()}>
                    {p.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                Used for generated client configs only (Cursor, Continue, Cline, Claude Code). To change the actual
                server context window, add a <code>--context-length</code> flag under Command Flags — that flag is what
                the SGLang server uses; if both are set, the flag wins and this field only affects client configs.
              </p>
            </div>
          )}
          {(!isNew || showStep2) && (
            <div>
              <div className="flex items-center gap-1">
                <label className={labelCls}>Max Output Length</label>
                <FieldHistoryDropdown
                  modelId={model?.model_id || ""}
                  field="max_output_length"
                  currentText={form.maxOutputLength}
                  onSelect={(v) => form.setMaxOutputLength(v)}
                />
              </div>
              <select
                value={form.maxOutputLength}
                onChange={(e) => form.setMaxOutputLength(e.target.value)}
                className={inputCls}
              >
                <option value="">default</option>
                {MAX_OUTPUT_LENGTH_PRESETS.map((p) => (
                  <option key={p.value} value={p.value.toString()}>
                    {p.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">
                Used for generated client configs only. To enforce a server-side cap, add a{" "}
                <code>--max-total-tokens</code> / related flag under Command Flags.
              </p>
            </div>
          )}
          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>Port</label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="port"
                currentText={form.port}
                onSelect={(v) => form.setPort(v)}
              />
            </div>
            <input
              type="number"
              value={form.port}
              onChange={(e) => form.setPort(e.target.value)}
              className={inputCls}
            />
          </div>

          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>Container Name</label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="container_name"
                currentText={form.containerName}
                onSelect={(v) => form.setContainerName(v)}
              />
            </div>
            <input
              type="text"
              value={form.containerName}
              onChange={(e) => form.setContainerName(e.target.value)}
              className={inputCls}
              placeholder={form.modelId ? `sgfleet-${form.modelId}` : "sgfleet-<model-id>"}
            />
          </div>
          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>Container Alias</label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="container_alias"
                currentText={form.containerAlias}
                onSelect={(v) => form.setContainerAlias(v)}
              />
            </div>
            <input
              type="text"
              value={form.containerAlias}
              onChange={(e) => form.setContainerAlias(e.target.value)}
              className={inputCls}
              placeholder={form.modelId ? `sgfleet-${form.modelId}` : "sgfleet-<model-id>"}
            />
          </div>

          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>Model Alias</label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="model_alias"
                currentText={form.modelAlias}
                onSelect={(v) => form.setModelAlias(v)}
              />
            </div>
            <input
              type="text"
              value={form.modelAlias}
              onChange={(e) => form.setModelAlias(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className={!isNew || showStep2 ? "" : "hidden"}>
            <div className="flex items-center gap-1">
              <label className={labelCls}>Grace Period (s)</label>
              <FieldHistoryDropdown
                modelId={model?.model_id || ""}
                field="grace_period"
                currentText={form.gracePeriod}
                onSelect={(v) => form.setGracePeriod(v)}
              />
            </div>
            <input
              type="number"
              value={form.gracePeriod}
              onChange={(e) => form.setGracePeriod(e.target.value)}
              className={inputCls}
            />
          </div>

          {(!isNew || showStep2) && (
            <div>
              <div className="flex items-center gap-1">
                <label className={labelCls}>GPU</label>
                <FieldHistoryDropdown
                  modelId={model?.model_id || ""}
                  field="gpu"
                  currentText={form.gpu || "auto"}
                  onSelect={(v) => form.setGpu(v)}
                />
              </div>
              <select value={form.gpu || "auto"} onChange={(e) => form.setGpu(e.target.value)} className={inputCls}>
                <option value="auto">auto (all GPUs)</option>
                {gpus.map((g) => (
                  <option key={g.index} value={g.index.toString()}>
                    {g.name} ({g.vram_gb} GB)
                  </option>
                ))}
              </select>
            </div>
          )}

          {(!isNew || showStep2) && (
            <div className="flex items-start gap-2">
              <input
                id="crash-diagnostics"
                type="checkbox"
                checked={form.crashDiagnostics}
                onChange={(e) => form.setCrashDiagnostics(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500"
              />
              <label htmlFor="crash-diagnostics" className="flex-1 cursor-pointer">
                <div className="text-sm font-medium text-gray-900 dark:text-white">Crash diagnostics</div>
                <p className="text-[11px] text-gray-400 dark:text-gray-500">
                  Enables CUDA core dumps for debugging (adds SYS_PTRACE and a core-dump dir). Off by default: dumps can
                  be large and contain prompt data. Turn on only while debugging a crash.
                </p>
              </label>
            </div>
          )}

          {(!isNew || showStep2) && (
            <>
              <KeyValueEditor
                label="Environment Variables"
                items={form.envVars}
                onChange={form.setEnvVars}
                placeholderKey="KEY"
                placeholderValue="VALUE"
                addLabel="Add variable"
                historySlot={
                  <FieldHistoryDropdown
                    modelId={model?.model_id || ""}
                    field="environment"
                    currentText={canonicalEnvText(envPairsToObj(form.envVars))}
                    toText={canonicalEnvText}
                    onSelect={(txt) => form.setEnvVars(envTextToPairs(txt))}
                  />
                }
              />

              <div className="col-span-3">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    <label className={labelCls}>Command Flags</label>
                    <FieldHistoryDropdown
                      modelId={model?.model_id || ""}
                      field="command_flags"
                      currentText={flagsText(form.commandFlags)}
                      toText={flagsValText}
                      onSelect={(txt) => form.setCommandFlags(flagsTextToPairs(txt))}
                    />
                  </div>
                  <a
                    href="https://docs.sglang.io/docs/advanced_features/server_arguments"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-indigo-500 hover:text-indigo-400 dark:text-indigo-400 dark:hover:text-indigo-300 transition"
                    title="View SGLang server arguments documentation"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mb-2">
                  Each row is one flag. Put the flag name (e.g. <code>--context-length</code>) in the left field and its
                  argument (e.g. <code>170124</code>) in the right field. Boolean flags leave the value empty.
                </p>
                <div className="space-y-1 mb-3">
                  {SGLANG_FLAG_CATEGORIES.map((cat) => (
                    <FlagCategorySection key={cat} category={cat} onSelect={handleFlagPick} />
                  ))}
                </div>
              </div>
              <div className="col-span-3">
                <div className="space-y-2">
                  {form.commandFlags.map((f, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="--flag"
                        value={f.key}
                        onChange={(e) => {
                          const next = [...form.commandFlags];
                          next[i] = { ...f, key: e.target.value };
                          form.setCommandFlags(next);
                        }}
                        className={`${inputCls} flex-1 font-mono`}
                      />
                      <input
                        type="text"
                        placeholder="value (optional)"
                        value={f.value}
                        onChange={(e) => {
                          const next = [...form.commandFlags];
                          next[i] = { ...f, value: e.target.value };
                          form.setCommandFlags(next);
                        }}
                        className={`${inputCls} flex-1 font-mono`}
                      />
                      <button
                        type="button"
                        onClick={() => form.setCommandFlags(form.commandFlags.filter((_, idx) => idx !== i))}
                        className="p-1 text-gray-400 hover:text-red-500 transition shrink-0"
                        aria-label="Remove"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => form.setCommandFlags([...form.commandFlags, { key: "", value: "" }])}
                    className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 transition"
                  >
                    + Add flag
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-4 mt-4 border-t border-gray-200 dark:border-slate-700">
          <button
            type="button"
            onClick={onCancel}
            disabled={form.saving}
            className="px-4 py-2 text-sm rounded bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-600 text-gray-700 dark:text-gray-300 transition disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={form.saving}
            className="px-4 py-2 text-sm rounded bg-indigo-600 hover:bg-indigo-700 text-white font-medium transition disabled:opacity-50"
          >
            {form.saving ? "Saving\u2026" : isNew ? "Create" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function PageHeader({ isNew, modelName }: { isNew: boolean; modelName?: string }) {
  return (
    <>
      <div className="mb-3">
        <Link
          to="/admin/models"
          className="inline-flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 transition"
        >
          <ChevronLeft className="w-4 h-4" />
          Back to Models
        </Link>
      </div>
      <nav aria-label="Breadcrumb" className="mb-4 text-xs text-gray-500 dark:text-gray-400">
        <ol className="flex items-center gap-1.5">
          <li>
            <Link to="/admin/models" className="hover:text-gray-800 dark:hover:text-gray-200 transition">
              Models
            </Link>
          </li>
          <li aria-hidden>/</li>
          <li className="text-gray-800 dark:text-gray-200 font-medium">{isNew ? "New Model" : `Edit: ${modelName}`}</li>
        </ol>
      </nav>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{isNew ? "Add Model" : "Edit Model"}</h1>
      </div>
    </>
  );
}
