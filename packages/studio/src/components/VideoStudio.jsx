"use client";

import { useState, useEffect, useRef, useCallback } from 'react';
import { generateVideo, generateI2V, uploadFile } from '../api-client.js';
import { useDisabledModels, filterEnabled } from '../hooks/useDisabledModels.js';
import { useDialog } from '../hooks/useDialog.jsx';
import GeneratingHint from './GeneratingHint.jsx';
import {
    t2vModels,
    i2vModels,
    v2vModels,
    getAspectRatiosForVideoModel,
    getDurationsForModel,
    getResolutionsForVideoModel,
    getAspectRatiosForI2VModel,
    getDurationsForI2VModel,
    getResolutionsForI2VModel,
    getAspectRatiosForV2VModel,
    getResolutionsForV2VModel,
    getModesForModel,
} from '../models.js';

// Modelo da Muapi que gera um vídeo novo mantendo o rosto/identidade de uma
// pessoa (1 foto de referência + prompt descrevendo a cena) — já funciona
// pelo mesmo fluxo de I2V que os outros modelos usam (image_url + prompt),
// só precisa estar selecionado quando um "Personagem" salvo é escolhido.
const CHARACTER_VIDEO_MODEL_ID = 'vidu-q2-reference';

// ── tiny helpers ──────────────────────────────────────────────────────────────

function getQualitiesForModel(modelList, modelId) {
    const model = modelList.find(m => m.id === modelId);
    return model?.inputs?.quality?.enum || [];
}

// Models in the "effects" family (VFX, AI Video Effects, Video Effects) require
// a specific named effect instead of a free-form prompt driving the motion —
// Muapi rejects the request with a 422 if this field is missing for them.
function getEffectNamesForModel(modelList, modelId) {
    const model = modelList.find(m => m.id === modelId);
    return model?.inputs?.name?.enum || [];
}

async function downloadFile(url, filename) {
    try {
        const response = await fetch(url);
        const blob = await response.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(blobUrl);
    } catch {
        window.open(url, '_blank');
    }
}

// Builds a public /share link for a result — see app/share/page.js. No
// backend call, no database row: the media URL is already public on
// Muapi's CDN (the same URL already used directly in <video> tags), so the
// link just carries it (+ type + a short prompt snippet) as query params.
function buildShareUrl(mediaUrl, kind, promptText) {
    const params = new URLSearchParams({ u: mediaUrl, t: kind });
    if (promptText) params.set('p', promptText.slice(0, 200));
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/share?${params.toString()}`;
}

// ── SVG icons (kept inline to avoid extra deps) ───────────────────────────────

const CheckSvg = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FC6305" strokeWidth="4">
        <polyline points="20 6 9 17 4 12" />
    </svg>
);

const VideoIconSvg = ({ className }) => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className}>
        <polygon points="23 7 16 12 23 17 23 7" />
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
    </svg>
);

const VideoReadySvg = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-primary">
        <polygon points="23 7 16 12 23 17 23 7" />
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
        <polyline points="7 10 10 13 15 8" stroke="#FC6305" strokeWidth="2.5" />
    </svg>
);

// ── Dropdown components ───────────────────────────────────────────────────────

function DropdownItem({ label, selected, onClick }) {
    return (
        <div
            className="flex items-center justify-between p-3.5 hover:bg-white/5 rounded-2xl cursor-pointer transition-all group"
            onClick={onClick}
        >
            <span className="text-xs font-bold text-white opacity-80 group-hover:opacity-100 capitalize">{label}</span>
            {selected && <CheckSvg />}
        </div>
    );
}

function ModelDropdown({ imageMode, selectedModel, onSelect, onClose, v2vIntent }) {
    const [search, setSearch] = useState('');
    const disabledModelIds = useDisabledModels();

    const generationModels = filterEnabled(imageMode ? i2vModels : t2vModels, disabledModelIds);
    // Always show every V2V tool here (watermark remover + the 3 editors) —
    // the quick toggle above just pre-selects one, it doesn't hide the rest.
    const currentV2VModels = filterEnabled(v2vModels, disabledModelIds);

    const lf = search.toLowerCase();
    const filteredMain = generationModels.filter(
        m => m.name.toLowerCase().includes(lf) || m.id.toLowerCase().includes(lf)
    );
    const filteredV2V = currentV2VModels.filter(
        m => m.name.toLowerCase().includes(lf) || m.id.toLowerCase().includes(lf)
    );

    const getIconColor = (m, isV2V) => {
        if (isV2V) return 'bg-primary/10 text-primary';
        if (m.id.includes('kling')) return 'bg-primary/10 text-primary';
        if (m.id.includes('veo')) return 'bg-primary/10 text-primary';
        if (m.id.includes('sora')) return 'bg-primary/10 text-primary';
        return 'bg-primary/10 text-primary';
    };

    const renderItem = (m, isV2V = false) => (
        <div
            key={m.id}
            className={`flex items-center justify-between p-3.5 hover:bg-white/5 rounded-2xl cursor-pointer transition-all border border-transparent hover:border-white/5 ${selectedModel === m.id ? 'bg-white/5 border-white/5' : ''}`}
            onClick={(e) => { e.stopPropagation(); onSelect(m, isV2V); onClose(); }}
        >
            <div className="flex items-center gap-3.5">
                <div className={`w-10 h-10 ${getIconColor(m, isV2V)} border border-white/5 rounded-xl flex items-center justify-center font-black text-sm shadow-inner uppercase`}>
                    {m.name.charAt(0)}
                </div>
                <div className="flex flex-col gap-0.5">
                    <span className="text-xs font-bold text-white tracking-tight">{m.name}</span>
                    {isV2V && (
                        <span className="text-[9px] text-primary/70">
                            {m.hasPrompt ? 'Envie um vídeo e descreva a edição' : 'Envie um vídeo pra usar'}
                        </span>
                    )}
                </div>
            </div>
            {selectedModel === m.id && <CheckSvg />}
        </div>
    );

    return (
        <div className="flex flex-col h-full max-h-[70vh]">
            <div className="px-2 pb-3 mb-2 border-b border-white/5 shrink-0">
                <div className="flex items-center gap-3 bg-white/5 rounded-xl px-4 py-2.5 border border-white/5 focus-within:border-primary/50 transition-colors">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="text-muted">
                        <circle cx="11" cy="11" r="8" />
                        <path d="M21 21l-4.35-4.35" />
                    </svg>
                    <input
                        type="text"
                        placeholder="Buscar modelos..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        onClick={e => e.stopPropagation()}
                        className="bg-transparent border-none text-xs text-white focus:ring-0 w-full p-0 outline-none"
                    />
                </div>
            </div>
            {v2vIntent ? (
                // Already working on an uploaded video — the matching V2V
                // tools are what the person came here for, so they go first.
                // Text-to-video models still show below in case they want to
                // start a fresh (non-video) generation instead.
                <div className="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar pr-1 pb-2">
                    <div className="text-[10px] font-bold text-primary/70 uppercase tracking-widest px-3 py-2 shrink-0">
                        Ferramentas de vídeo
                    </div>
                    {filteredV2V.map(m => renderItem(m, true))}
                    {filteredMain.length > 0 && (
                        <>
                            <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 mt-1 border-t border-white/5">
                                Ou gerar do zero (texto-para-vídeo)
                            </div>
                            {filteredMain.map(m => renderItem(m, false))}
                        </>
                    )}
                </div>
            ) : (
                <div className="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar pr-1 pb-2">
                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 shrink-0">
                        Modelos de vídeo
                    </div>
                    {filteredMain.map(m => renderItem(m, false))}
                    {filteredV2V.length > 0 && (
                        <>
                            <div className="text-[10px] font-bold text-primary/70 uppercase tracking-widest px-3 py-2 mt-1 border-t border-white/5">
                                Ferramentas de vídeo
                            </div>
                            {filteredV2V.map(m => renderItem(m, true))}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

// ── Control button ────────────────────────────────────────────────────────────

function ControlBtn({ icon, label, onClick, style }) {
    return (
        <button
            type="button"
            onClick={onClick}
            style={style}
            className="flex items-center gap-1.5 md:gap-2.5 px-3 md:px-4 py-2 md:py-2.5 bg-white/5 hover:bg-white/10 rounded-xl md:rounded-2xl transition-all border border-white/5 group whitespace-nowrap"
        >
            {icon}
            <span className="text-xs font-bold text-white group-hover:text-primary transition-colors">{label}</span>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" className="opacity-20 group-hover:opacity-100 transition-opacity">
                <path d="M6 9l6 6 6-6" />
            </svg>
        </button>
    );
}

// ── Dropdown panel ─────────────────────────────────────────────────────────────
// Rendered inside a `relative` wrapper div; floats above the anchor button.


// ── Main component ────────────────────────────────────────────────────────────

export default function VideoStudio({ apiKey, onGenerationComplete, historyItems, onAuthRequired, onInsufficientCredits, onGeneratingChange, minimal = false }) {
    const { alert, confirm, prompt: promptDialog, dialog } = useDialog();

    // ── mode state ──
    const [imageMode, setImageMode] = useState(false);   // i2v
    const [v2vMode, setV2vMode] = useState(false);
    // 'edit' | 'watermark' — which of the two V2V intents is active once a
    // video is uploaded; drives both the quick toggle and which tools the
    // model dropdown shows.
    const [v2vIntent, setV2vIntent] = useState('edit');
    const disabledModelIds = useDisabledModels();

    // ── model / params ──
    const defaultModel = filterEnabled(t2vModels, disabledModelIds)[0] || t2vModels[0];
    const [selectedModel, setSelectedModel] = useState(defaultModel.id);
    const [selectedModelName, setSelectedModelName] = useState(defaultModel.name);
    const [selectedAr, setSelectedAr] = useState(defaultModel.inputs?.aspect_ratio?.default || '16:9');
    const [selectedDuration, setSelectedDuration] = useState(defaultModel.inputs?.duration?.default || 5);
    const [selectedResolution, setSelectedResolution] = useState(defaultModel.inputs?.resolution?.default || '');
    const [selectedQuality, setSelectedQuality] = useState(defaultModel.inputs?.quality?.default || '');
    const [selectedMode, setSelectedMode] = useState('');
    const [selectedEffectName, setSelectedEffectName] = useState('');

    // ── upload progress ──
    const [imageProgress, setImageProgress] = useState(0);
    const [videoProgress, setVideoProgress] = useState(0);

    // ── control visibility ──
    const [showAr, setShowAr] = useState(true);
    const [showDuration, setShowDuration] = useState(true);
    const [showResolution, setShowResolution] = useState(false);
    const [showQuality, setShowQuality] = useState(false);
    const [showMode, setShowMode] = useState(false);
    const [showEffectName, setShowEffectName] = useState(false);

    // ── uploads ──
    const [uploadedImageUrl, setUploadedImageUrl] = useState(null);
    const [imageUploading, setImageUploading] = useState(false);
    const [uploadedVideoUrl, setUploadedVideoUrl] = useState(null);
    const [videoUploading, setVideoUploading] = useState(false);
    const [uploadedVideoName, setUploadedVideoName] = useState(null);

    // ── personagens (fotos de referência salvas) ──
    const [characters, setCharacters] = useState([]);
    const [selectedCharacterId, setSelectedCharacterId] = useState(null);

    useEffect(() => {
        fetch('/api/characters', { credentials: 'include' })
            .then(r => (r.ok ? r.json() : { characters: [] }))
            .then(data => setCharacters(data.characters || []))
            .catch(() => {});
    }, []);

    // ── generation / canvas ──
    const [generating, setGenerating] = useState(false);
    const [generateError, setGenerateError] = useState(null);

    // Tells StandaloneShell whether a generation is in flight here, so it
    // can warn before letting the person switch studio tabs / leave the
    // page — reading `generating` itself (instead of calling this at every
    // setGenerating call site) means no path that flips it can be missed.
    useEffect(() => {
        onGeneratingChange?.(generating);
    }, [generating, onGeneratingChange]);

    const [canvasUrl, setCanvasUrl] = useState(null);
    const [canvasModel, setCanvasModel] = useState(null);
    const [showCanvas, setShowCanvas] = useState(false);
    const [lastGenerationId, setLastGenerationId] = useState(null);
    const [lastGenerationModel, setLastGenerationModel] = useState(null);

    // ── share ──
    const [shareCopied, setShareCopied] = useState(false);

    // ── history ──
    const [localHistory, setLocalHistory] = useState([]);
    const [activeHistoryIdx, setActiveHistoryIdx] = useState(0);

    // ── dropdown ──
    const [openDropdown, setOpenDropdown] = useState(null); // 'model'|'ar'|'duration'|'resolution'|'quality'|'mode'|null

    // ── prompt ──
    const [prompt, setPrompt] = useState('');
    const [promptDisabled, setPromptDisabled] = useState(false);

    // ── refs ──
    const containerRef = useRef(null);
    const textareaRef = useRef(null);
    const dropdownRef = useRef(null);
    const imageFileInputRef = useRef(null);
    const videoFileInputRef = useRef(null);
    const resultVideoRef = useRef(null);

    // ── derived data ──
    const history = historyItems ?? localHistory;

    const getCurrentModels = useCallback(() => {
        if (v2vMode) return filterEnabled(v2vModels, disabledModelIds);
        return filterEnabled(imageMode ? i2vModels : t2vModels, disabledModelIds);
    }, [imageMode, v2vMode, disabledModelIds]);

    const getCurrentAspectRatios = useCallback((id) =>
        v2vMode ? getAspectRatiosForV2VModel(id) : (imageMode ? getAspectRatiosForI2VModel(id) : getAspectRatiosForVideoModel(id)),
        [imageMode, v2vMode]);

    const getCurrentDurations = useCallback((id) =>
        v2vMode ? [] : (imageMode ? getDurationsForI2VModel(id) : getDurationsForModel(id)),
        [imageMode, v2vMode]);

    const getCurrentResolutions = useCallback((id) =>
        v2vMode ? getResolutionsForV2VModel(id) : (imageMode ? getResolutionsForI2VModel(id) : getResolutionsForVideoModel(id)),
        [imageMode, v2vMode]);

    const getCurrentModel = useCallback(() =>
        getCurrentModels().find(m => m.id === selectedModel),
        [getCurrentModels, selectedModel]);

    // ── update controls when model/mode changes ──────────────────────────────
    const applyControlsForModel = useCallback((modelId, isImageMode, isV2vMode) => {
        if (isV2vMode) {
            setShowDuration(false); setShowQuality(false); setShowMode(false); setShowEffectName(false);

            const model = v2vModels.find(m => m.id === modelId);

            const ars = getAspectRatiosForV2VModel(modelId);
            if (ars.length > 0) { setSelectedAr(model?.inputs?.aspect_ratio?.default || ars[0]); setShowAr(true); } else { setShowAr(false); }

            const resolutions = getResolutionsForV2VModel(modelId);
            if (resolutions.length > 0) { setSelectedResolution(model?.inputs?.resolution?.default || resolutions[0]); setShowResolution(true); } else { setShowResolution(false); }

            return;
        }

        const modelList = isImageMode ? i2vModels : t2vModels;
        const model = modelList.find(m => m.id === modelId);

        const ars = isImageMode ? getAspectRatiosForI2VModel(modelId) : getAspectRatiosForVideoModel(modelId);
        if (ars.length > 0) { setSelectedAr(ars[0]); setShowAr(true); } else { setShowAr(false); }

        const durations = isImageMode ? getDurationsForI2VModel(modelId) : getDurationsForModel(modelId);
        if (durations.length > 0) { setSelectedDuration(durations[0]); setShowDuration(true); } else { setShowDuration(false); }

        const resolutions = isImageMode ? getResolutionsForI2VModel(modelId) : getResolutionsForVideoModel(modelId);
        if (resolutions.length > 0) { setSelectedResolution(resolutions[0]); setShowResolution(true); } else { setShowResolution(false); }

        const qualities = getQualitiesForModel(modelList, modelId);
        if (qualities.length > 0) {
            setSelectedQuality(model?.inputs?.quality?.default || qualities[0]);
            setShowQuality(true);
        } else { setSelectedQuality(''); setShowQuality(false); }

        const modes = getModesForModel(modelId);
        if (modes.length > 0) {
            setSelectedMode(model?.inputs?.mode?.default || modes[0]);
            setShowMode(true);
        } else { setSelectedMode(''); setShowMode(false); }

        const effectNames = getEffectNamesForModel(modelList, modelId);
        if (effectNames.length > 0) {
            setSelectedEffectName(model?.inputs?.name?.default || effectNames[0]);
            setShowEffectName(true);
        } else { setSelectedEffectName(''); setShowEffectName(false); }
    }, []);

    // Initialise controls for default model on mount
    useEffect(() => {
        applyControlsForModel(defaultModel.id, false, false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ── close dropdown on outside click ─────────────────────────────────────
    useEffect(() => {
        if (!openDropdown) return;
        const handler = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setOpenDropdown(null);
            }
        };
        window.addEventListener('click', handler);
        return () => window.removeEventListener('click', handler);
    }, [openDropdown]);

    // ── textarea auto-resize ──────────────────────────────────────────────────
    const handlePromptInput = (e) => {
        setPrompt(e.target.value);
        const el = e.target;
        el.style.height = 'auto';
        const maxH = window.innerWidth < 768 ? 150 : 250;
        el.style.height = Math.min(el.scrollHeight, maxH) + 'px';
    };

    // ── image upload ─────────────────────────────────────────────────────────
    const handleImageFileChange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) {
          await alert("A imagem ultrapassa o limite de 10MB.");
          return;
        }
        setImageUploading(true);
        setImageProgress(0);

        try {
            const url = await uploadFile(apiKey, file, (pct) => {
                setImageProgress(pct);
            });
            setUploadedImageUrl(url);
            setSelectedCharacterId(null);

            // Clear v2v if active
            setUploadedVideoUrl(null);
            setUploadedVideoName(null);
            setV2vMode(false);

            if (!imageMode) {
                const firstI2V = filterEnabled(i2vModels, disabledModelIds)[0];
                setImageMode(true);
                setSelectedModel(firstI2V.id);
                setSelectedModelName(firstI2V.name);
                applyControlsForModel(firstI2V.id, true, false);
            }
            setPromptDisabled(false);
        } catch (err) {
            console.error('[VideoStudio] Image upload failed:', err);
            await alert(`Falha ao enviar a imagem: ${err.message}`);
        } finally {
            setImageUploading(false);
            setImageProgress(0);
            if (imageFileInputRef.current) imageFileInputRef.current.value = '';
        }
    };

    const clearImageUpload = () => {
        setUploadedImageUrl(null);
        setSelectedCharacterId(null);
        setImageMode(false);
        const first = (filterEnabled(t2vModels, disabledModelIds)[0] || t2vModels[0]);
        setSelectedModel(first.id);
        setSelectedModelName(first.name);
        applyControlsForModel(first.id, false, false);
        setPromptDisabled(false);
    };

    // ── video upload ─────────────────────────────────────────────────────────
    const handleVideoFileChange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 50 * 1024 * 1024) {
          await alert("O vídeo ultrapassa o limite de 50MB.");
          return;
        }
        setVideoUploading(true);
        setVideoProgress(0);
        try {
            const url = await uploadFile(apiKey, file, (pct) => {
                setVideoProgress(pct);
            });
            setUploadedVideoUrl(url);
            setUploadedVideoName(file.name);

            // Clear image mode if active
            if (imageMode) {
                setUploadedImageUrl(null);
                setImageMode(false);
            }
            setSelectedCharacterId(null);
            setV2vMode(true);
            // If a V2V tool was already selected (e.g. the person picked one
            // of the prompt-driven editors from the model dropdown before
            // uploading the video), keep it — only fall back to the first
            // V2V tool (watermark remover) when nothing was picked yet.
            const alreadyV2V = v2vModels.find(m => m.id === selectedModel);
            // No model picked yet — default to a real editing tool (one that
            // takes a prompt) instead of the watermark remover, since that's
            // what most people uploading a video actually want to do.
            const enabledV2V = filterEnabled(v2vModels, disabledModelIds);
            const fallbackV2V = enabledV2V.find(m => m.hasPrompt) || enabledV2V[0] || v2vModels[0];
            const targetV2V = alreadyV2V || fallbackV2V;
            setSelectedModel(targetV2V.id);
            setSelectedModelName(targetV2V.name);
            applyControlsForModel(targetV2V.id, false, true);
            setPrompt('');
            setPromptDisabled(!targetV2V.hasPrompt);
            setV2vIntent(targetV2V.hasPrompt ? 'edit' : 'watermark');
        } catch (err) {
            console.error('[VideoStudio] Video upload failed:', err);
            await alert(`Falha ao enviar o vídeo: ${err.message}`);
        } finally {
            setVideoUploading(false);
            setVideoProgress(0);
            if (videoFileInputRef.current) videoFileInputRef.current.value = '';
        }
    };

    const clearVideoUpload = () => {
        setUploadedVideoUrl(null);
        setUploadedVideoName(null);
        setV2vMode(false);
        setV2vIntent('edit');
        const first = (filterEnabled(t2vModels, disabledModelIds)[0] || t2vModels[0]);
        setSelectedModel(first.id);
        setSelectedModelName(first.name);
        applyControlsForModel(first.id, false, false);
        setPromptDisabled(false);
    };

    // ── quick "what do you want to do with this video" toggle ─────────────────
    // Switches between the watermark remover and the pool of prompt-driven
    // editors (Runway Aleph, Wan 2.2 Edit Video, Seedance 2.5 Video Edit).
    // Keeps the currently selected model if it already matches the chosen
    // intent, otherwise picks the first enabled tool that does.
    const selectV2VIntent = useCallback((intent) => {
        const pool = filterEnabled(v2vModels, disabledModelIds);
        const list = pool.length ? pool : v2vModels;
        const matchesIntent = (m) => (intent === 'edit' ? m.hasPrompt : !m.hasPrompt);
        const current = list.find(m => m.id === selectedModel);
        const target = (current && matchesIntent(current)) ? current : (list.find(matchesIntent) || list[0]);
        if (!target) return;
        setSelectedModel(target.id);
        setSelectedModelName(target.name);
        applyControlsForModel(target.id, false, true);
        setPrompt('');
        setPromptDisabled(!target.hasPrompt);
        setV2vIntent(intent);
    }, [selectedModel, disabledModelIds, applyControlsForModel]);

    // ── model selection from dropdown ─────────────────────────────────────────
    const handleModelSelect = useCallback((m, isV2V) => {
        setSelectedCharacterId(null);
        if (isV2V) {
            setV2vMode(true);
            setImageMode(false);
            setUploadedImageUrl(null);
            setSelectedModel(m.id);
            setSelectedModelName(m.name);
            applyControlsForModel(m.id, false, true);
            setPrompt('');
            // Prompt-driven V2V tools (Runway Aleph, Wan 2.2 Edit Video,
            // Seedance 2.5 Video Edit) need a description of the edit —
            // only the no-prompt tools (watermark remover) keep it disabled.
            setPromptDisabled(!m.hasPrompt);
            setV2vIntent(m.hasPrompt ? 'edit' : 'watermark');
        } else {
            if (v2vMode) {
                setV2vMode(false);
                setUploadedVideoUrl(null);
                setUploadedVideoName(null);
                setPromptDisabled(false);
            }
            setSelectedModel(m.id);
            setSelectedModelName(m.name);
            applyControlsForModel(m.id, imageMode, false);
        }
    }, [v2vMode, imageMode, applyControlsForModel]);

    // ── Personagens ──────────────────────────────────────────────────────────
    // Escolher um personagem salvo: usa a foto de referência dele como se
    // fosse um upload normal de imagem (i2v). Se o modelo que já está
    // escolhido aceita imagem (i2v), ele é MANTIDO — a pessoa escolheu aquele
    // modelo de propósito. Só quando o modelo atual não aceita imagem (ex.:
    // texto→vídeo) é que troca pro modelo "reference" da Muapi (mantém o
    // rosto, o prompt só descreve a cena nova).
    const handleSelectCharacter = useCallback((character) => {
        const availableI2V = filterEnabled(i2vModels, disabledModelIds);
        // 1) modelo atual já é i2v → mantém; 2) modelo atual é t2v → usa o "irmão"
        // i2v da mesma família (ex.: kling-v3.0-pro-text-to-video →
        // kling-v3.0-pro-image-to-video); 3) senão cai no Vidu Q2 Reference.
        const siblingId = String(selectedModel || '')
            .replace(/-text-to-video-fast$/, '-image-to-video-fast')
            .replace(/-text-to-video$/, '-image-to-video')
            .replace(/-t2v$/, '-i2v')
            .replace(/-t2v-fast$/, '-i2v-fast');
        const currentI2V = imageMode
            ? availableI2V.find(m => m.id === selectedModel)
            : availableI2V.find(m => m.id === siblingId);
        const charModel = currentI2V
            || availableI2V.find(m => m.id === CHARACTER_VIDEO_MODEL_ID)
            || availableI2V[0];
        if (!charModel) {
            alert('Nenhum modelo de personagem consistente disponível agora.');
            return;
        }
        if (v2vMode) {
            setV2vMode(false);
            setUploadedVideoUrl(null);
            setUploadedVideoName(null);
            setPromptDisabled(false);
        }
        setUploadedImageUrl(character.reference_image_url);
        setImageMode(true);
        setSelectedModel(charModel.id);
        setSelectedModelName(charModel.name);
        applyControlsForModel(charModel.id, true, false);
        setSelectedCharacterId(character.id);
        setOpenDropdown(null);
    }, [disabledModelIds, v2vMode, imageMode, selectedModel, applyControlsForModel]);

    // Salva a foto de referência já enviada (modo imagem, i2v) como um
    // personagem com nome, pra não precisar reenviar a mesma foto depois.
    const handleSaveCurrentAsCharacter = useCallback(async () => {
        if (!uploadedImageUrl) {
            await alert('Envie 1 foto de referência (só o rosto/pessoa) antes de salvar como personagem.');
            return;
        }
        const name = await promptDialog('Nome do personagem:');
        if (!name) return;
        try {
            const res = await fetch('/api/characters', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ name, reference_image_url: uploadedImageUrl }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Falha ao salvar personagem');
            setCharacters(prev => [...prev, data.character]);
            setSelectedCharacterId(data.character.id);
            setOpenDropdown(null);
        } catch (err) {
            await alert(`Falha ao salvar personagem: ${err.message}`);
        }
    }, [uploadedImageUrl, promptDialog, alert]);

    const handleDeleteCharacter = useCallback(async (character) => {
        const ok = await confirm(`Excluir o personagem "${character.name}"?`);
        if (!ok) return;
        try {
            const res = await fetch(`/api/characters/${character.id}`, {
                method: 'DELETE',
                credentials: 'include',
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Falha ao excluir personagem');
            }
            setCharacters(prev => prev.filter(c => c.id !== character.id));
            if (selectedCharacterId === character.id) setSelectedCharacterId(null);
        } catch (err) {
            await alert(`Falha ao excluir personagem: ${err.message}`);
        }
    }, [confirm, alert, selectedCharacterId]);

    // ── add to local history ──────────────────────────────────────────────────
    const addToLocalHistory = useCallback((entry) => {
        setLocalHistory(prev => [entry, ...prev].slice(0, 30));
        setActiveHistoryIdx(0);
    }, []);

    // ── show result in canvas ─────────────────────────────────────────────────
    const showVideoInCanvas = useCallback((url, model) => {
        setCanvasUrl(url);
        setCanvasModel(model);
        setShowCanvas(true);
    }, []);

    // ── share ──────────────────────────────────────────────────────────────────
    const handleShare = async () => {
        if (!canvasUrl) return;
        const entry = history.find((e) => e.url === canvasUrl);
        const shareUrl = buildShareUrl(canvasUrl, 'video', entry?.prompt);
        try {
            await navigator.clipboard.writeText(shareUrl);
        } catch {
            await promptDialog('Copie o link do compartilhamento:', shareUrl);
            return;
        }
        setShareCopied(true);
        setTimeout(() => setShareCopied(false), 2000);
    };

    // ── generate ──────────────────────────────────────────────────────────────
    const handleGenerate = useCallback(async () => {
        if (onAuthRequired) { onAuthRequired(); return; }
        const currentModel = getCurrentModel();
        const isExtendMode = currentModel?.requiresRequestId;
        const trimmedPrompt = prompt.trim();

        if (v2vMode) {
            if (!uploadedVideoUrl) { await alert('Envie um vídeo primeiro.'); return; }
            if (currentModel?.hasPrompt && !trimmedPrompt) { await alert('Descreva a edição que você quer aplicar no vídeo.'); return; }
        } else if (isExtendMode) {
            if (!lastGenerationId) { await alert('Nenhuma geração do Seedance 2.0 encontrada pra continuar. Gere um vídeo primeiro.'); return; }
        } else if (imageMode) {
            if (!uploadedImageUrl) { await alert('Envie uma imagem inicial primeiro.'); return; }
        } else {
            if (!trimmedPrompt) { await alert('Digite um prompt para gerar um vídeo.'); return; }
        }

        setGenerating(true);
        setGenerateError(null);

        let hadError = false;

        try {
            let res;

            if (v2vMode) {
                // V2V: video_url is always sent; prompt/aspect_ratio/resolution
                // are only sent when this specific tool's own `inputs` say it
                // accepts them (see models.js) — the watermark remover takes
                // none of those, the edit tools take prompt (+ resolution or
                // aspect_ratio depending on the model).
                const v2vParams = { model: selectedModel, video_url: uploadedVideoUrl };
                if (currentModel?.hasPrompt) v2vParams.prompt = trimmedPrompt;
                if (getAspectRatiosForV2VModel(selectedModel).length > 0) v2vParams.aspect_ratio = selectedAr;
                if (getResolutionsForV2VModel(selectedModel).length > 0) v2vParams.resolution = selectedResolution;

                res = await generateVideo(apiKey, v2vParams);
                if (!res?.url) throw new Error('A API não retornou a URL do vídeo');

                const genId = res.id || Date.now().toString();
                setLastGenerationId(null);
                setLastGenerationModel(null);
                const entry = {
                    id: genId, url: res.url,
                    prompt: currentModel?.hasPrompt ? trimmedPrompt : '',
                    model: selectedModel, timestamp: new Date().toISOString(),
                };
                addToLocalHistory(entry);
                showVideoInCanvas(res.url, selectedModel);
                if (onGenerationComplete) onGenerationComplete({ url: res.url, model: selectedModel, prompt: entry.prompt, type: 'video' });

            } else if (imageMode) {
                const i2vParams = { model: selectedModel, image_url: uploadedImageUrl };
                if (trimmedPrompt) i2vParams.prompt = trimmedPrompt;
                i2vParams.aspect_ratio = selectedAr;
                const durations = getDurationsForI2VModel(selectedModel);
                if (durations.length > 0) i2vParams.duration = selectedDuration;
                const resolutions = getResolutionsForI2VModel(selectedModel);
                if (resolutions.length > 0) i2vParams.resolution = selectedResolution;
                if (selectedQuality) i2vParams.quality = selectedQuality;
                if (selectedMode) i2vParams.mode = selectedMode;
                if (showEffectName) {
                    if (!selectedEffectName) throw new Error('Escolha um tipo de efeito primeiro.');
                    i2vParams.name = selectedEffectName;
                    // "effects" family models (AI Video Effects, VFX, etc.) require
                    // this field present even when empty — Muapi merges it into a
                    // predefined template for the chosen effect. Other i2v models
                    // treat it as genuinely optional, so this only applies here.
                    i2vParams.prompt = trimmedPrompt || '';
                }

                res = await generateI2V(apiKey, i2vParams);
                if (!res?.url) throw new Error('A API não retornou a URL do vídeo');

                const genId = res.id || Date.now().toString();
                if (selectedModel === 'seedance-v2.0-i2v') {
                    setLastGenerationId(genId);
                    setLastGenerationModel(selectedModel);
                } else {
                    setLastGenerationId(null);
                    setLastGenerationModel(null);
                }
                const entry = { id: genId, url: res.url, prompt: trimmedPrompt, model: selectedModel, aspect_ratio: selectedAr, duration: selectedDuration, timestamp: new Date().toISOString() };
                addToLocalHistory(entry);
                showVideoInCanvas(res.url, selectedModel);
                if (onGenerationComplete) onGenerationComplete({ url: res.url, model: selectedModel, prompt: trimmedPrompt, type: 'video' });

            } else {
                // T2V (including extend mode)
                const params = { model: selectedModel };
                if (trimmedPrompt) params.prompt = trimmedPrompt;

                if (isExtendMode) {
                    params.request_id = lastGenerationId;
                } else {
                    params.aspect_ratio = selectedAr;
                }

                const durations = getDurationsForModel(selectedModel);
                if (durations.length > 0) params.duration = selectedDuration;
                const resolutions = getResolutionsForVideoModel(selectedModel);
                if (resolutions.length > 0) params.resolution = selectedResolution;
                if (selectedQuality) params.quality = selectedQuality;
                if (selectedMode) params.mode = selectedMode;

                res = await generateVideo(apiKey, params);
                if (!res?.url) throw new Error('A API não retornou a URL do vídeo');

                const genId = res.id || Date.now().toString();
                if (selectedModel === 'seedance-v2.0-t2v' || selectedModel === 'seedance-v2.0-i2v') {
                    setLastGenerationId(genId);
                    setLastGenerationModel(selectedModel);
                } else {
                    setLastGenerationId(null);
                    setLastGenerationModel(null);
                }
                const entry = { id: genId, url: res.url, prompt: trimmedPrompt, model: selectedModel, aspect_ratio: selectedAr, duration: selectedDuration, timestamp: new Date().toISOString() };
                addToLocalHistory(entry);
                showVideoInCanvas(res.url, selectedModel);
                if (onGenerationComplete) onGenerationComplete({ url: res.url, model: selectedModel, prompt: trimmedPrompt, type: 'video' });
            }
        } catch (e) {
            hadError = true;
            console.error('[VideoStudio]', e);
            if (e.insufficientCredits && onInsufficientCredits) {
                onInsufficientCredits();
            } else {
                setGenerateError(e.message?.slice(0, 80) || 'Generation failed');
                setTimeout(() => setGenerateError(null), 4000);
            }
        } finally {
            setGenerating(false);
        }
    }, [
        apiKey, prompt, v2vMode, imageMode, selectedModel, selectedAr, selectedDuration,
        selectedResolution, selectedQuality, selectedMode, selectedEffectName, showEffectName, uploadedImageUrl, uploadedVideoUrl,
        lastGenerationId, getCurrentModel, addToLocalHistory, showVideoInCanvas, onGenerationComplete, onAuthRequired, onInsufficientCredits,
    ]);

    // ── reset to prompt bar ───────────────────────────────────────────────────
    const resetToPromptBar = useCallback(() => {
        setShowCanvas(false);
    }, []);

    const handleNewPrompt = useCallback(() => {
        resetToPromptBar();
        setPrompt('');
        setUploadedImageUrl(null);
        setImageMode(false);
        setUploadedVideoUrl(null);
        setUploadedVideoName(null);
        setV2vMode(false);
        const first = (filterEnabled(t2vModels, disabledModelIds)[0] || t2vModels[0]);
        setSelectedModel(first.id);
        setSelectedModelName(first.name);
        applyControlsForModel(first.id, false, false);
        setPromptDisabled(false);
        setTimeout(() => textareaRef.current?.focus(), 50);
    }, [resetToPromptBar, applyControlsForModel]);

    const handleExtend = useCallback(() => {
        if (!lastGenerationId) return;
        resetToPromptBar();
        setPrompt('');
        setUploadedImageUrl(null);
        setImageMode(false);
        setSelectedModel('seedance-v2.0-extend');
        setSelectedModelName('Seedance 2.0 Extend');
        applyControlsForModel('seedance-v2.0-extend', false, false);
        setPromptDisabled(false);
        setTimeout(() => textareaRef.current?.focus(), 50);
    }, [lastGenerationId, resetToPromptBar, applyControlsForModel]);

    // ── derived UI values ────────────────────────────────────────────────────
    const isSeedance2Canvas = canvasModel === 'seedance-v2.0-t2v' || canvasModel === 'seedance-v2.0-i2v';
    const currentModelObj = getCurrentModel();
    const isExtendMode = currentModelObj?.requiresRequestId;

    const promptPlaceholder = v2vMode
        ? (currentModelObj?.hasPrompt
            ? 'Descreva a edição que você quer aplicar no vídeo (ex: troque o cenário para uma praia ao pôr do sol)'
            : 'Vídeo pronto, clique em Gerar pra remover a marca d’água')
        : imageMode
            ? 'Descreva o movimento ou efeito (opcional)'
            : isExtendMode
                ? 'Opcional: descreva como continuar o vídeo...'
                : 'Descreva o vídeo que você quer criar';

    const toggleDropdown = (type) => (e) => {
        e.stopPropagation();
        setOpenDropdown(prev => prev === type ? null : type);
    };

    // ── render ────────────────────────────────────────────────────────────────
    return (
        <div
            ref={containerRef}
            className={`w-full h-full flex flex-col items-center justify-center bg-transparent relative p-4 md:p-6 ${minimal ? "overflow-visible" : "overflow-y-auto custom-scrollbar overflow-x-hidden"}`}
        >
            {dialog}

            {/* ── History Sidebar ── */}
            {history.length > 0 && (
                <div className="fixed right-0 top-0 h-full w-20 md:w-24 bg-black/60 backdrop-blur-xl border-l border-white/5 z-50 flex flex-col items-center py-4 gap-3 overflow-y-auto transition-all duration-500">
                    <div className="text-[9px] font-bold text-muted uppercase tracking-widest mb-2">Histórico</div>
                    <div className="flex flex-col gap-2 w-full px-2">
                        {history.map((entry, idx) => (
                            <div
                                key={entry.id || idx}
                                className={`relative group/thumb cursor-pointer rounded-xl overflow-hidden border-2 transition-all duration-300 ${activeHistoryIdx === idx ? 'border-primary shadow-glow' : 'border-white/10 hover:border-white/30'}`}
                                onClick={(e) => {
                                    if (e.target.closest('.hist-download')) {
                                        downloadFile(entry.url, `video-${entry.id || idx}.mp4`);
                                        return;
                                    }
                                    setActiveHistoryIdx(idx);
                                    if (entry.model === 'seedance-v2.0-t2v' || entry.model === 'seedance-v2.0-i2v') {
                                        setLastGenerationId(entry.id);
                                        setLastGenerationModel(entry.model);
                                    } else {
                                        setLastGenerationId(null);
                                        setLastGenerationModel(null);
                                    }
                                    showVideoInCanvas(entry.url, entry.model);
                                }}
                            >
                                <video src={entry.url} preload="metadata" muted className="w-full aspect-square object-cover" />
                                <div className="absolute inset-0 bg-black/60 opacity-0 group-hover/thumb:opacity-100 transition-opacity flex items-center justify-center gap-1">
                                    <button className="hist-download p-1.5 bg-primary rounded-lg text-black hover:scale-110 transition-transform" title="Baixar">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                                            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* ── Canvas / Result View ── */}
            {showCanvas && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 min-[800px]:p-16 z-10 transition-all duration-1000">
                    <div className="relative group">
                        <video
                            ref={resultVideoRef}
                            key={canvasUrl}
                            src={canvasUrl}
                            className="max-h-[60vh] max-w-[80vw] rounded-3xl shadow-3xl border border-white/10 interactive-glow object-contain"
                            controls
                            loop
                            autoPlay
                            muted
                            playsInline
                        />
                    </div>
                    <div className="mt-6 flex gap-3 justify-center">
                        <button
                            type="button"
                            onClick={handleGenerate}
                            disabled={generating}
                            className="bg-white/10 hover:bg-white/20 px-6 py-2.5 rounded-2xl text-xs font-bold transition-all border border-white/5 backdrop-blur-lg text-white"
                        >
                            ↻ Gerar de novo
                        </button>
                        {isSeedance2Canvas && (
                            <button
                                type="button"
                                onClick={handleExtend}
                                className="bg-white/10 hover:bg-white/20 px-6 py-2.5 rounded-2xl text-xs font-bold transition-all border border-primary/30 text-primary backdrop-blur-lg"
                                title="Continuar este vídeo usando o Seedance 2.0 Extend"
                            >
                                ↗ Continuar
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                const entry = history.find(e => e.url === canvasUrl);
                                downloadFile(canvasUrl, `video-${entry?.id || 'clip'}.mp4`);
                            }}
                            className="bg-primary text-black px-6 py-2.5 rounded-2xl text-xs font-bold transition-all shadow-glow active:scale-95"
                        >
                            ↓ Baixar
                        </button>
                        <button
                            type="button"
                            onClick={handleShare}
                            className="bg-white/10 hover:bg-white/20 px-6 py-2.5 rounded-2xl text-xs font-bold transition-all border border-white/5 backdrop-blur-lg text-white"
                        >
                            {shareCopied ? '✓ Link copiado!' : '↗ Compartilhar'}
                        </button>
                        <button
                            type="button"
                            onClick={handleNewPrompt}
                            className="bg-white/10 hover:bg-white/20 px-6 py-2.5 rounded-2xl text-xs font-bold transition-all border border-white/5 backdrop-blur-lg text-white"
                        >
                            + Novo
                        </button>
                    </div>
                </div>
            )}

            {/* ── Hero + Prompt Bar (hidden when canvas is showing) ── */}
            {!showCanvas && (
                <>
                    {/* Hero */}
                    <div className={`flex flex-col items-center mb-6 md:mb-10 animate-fade-in-up transition-all duration-700${minimal ? " hidden" : ""}`}>
                        <div className="mb-5 relative group">
                            <div className="absolute inset-0 bg-primary/20 blur-[100px] rounded-full opacity-40 group-hover:opacity-70 transition-opacity duration-1000" />
                            <div className="relative w-20 h-20 md:w-28 md:h-28 bg-white/40 rounded-3xl flex items-center justify-center border border-white/5 overflow-hidden">
                                <svg width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" className="text-primary opacity-20 absolute -right-4 -bottom-4">
                                    <polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                                </svg>
                                <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center border border-primary/20 shadow-glow relative z-10">
                                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-primary">
                                        <polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                                    </svg>
                                </div>
                                <div className="absolute top-4 right-4 text-primary animate-pulse">✨</div>
                            </div>
                        </div>
                        <h1 className="text-xl sm:text-2xl md:text-4xl font-black text-white tracking-normal uppercase mb-2 selection:bg-primary selection:text-black text-center px-4">
                            Estúdio de Vídeo
                        </h1>
                        <p className="text-secondary text-sm font-medium tracking-wide opacity-60">
                            Anime imagens em vídeos incríveis com IA e efeitos de movimento
                        </p>
                    </div>

                    {/* Prompt Bar */}
                    <div className="w-full max-w-4xl relative z-40 animate-fade-in-up" style={{ animationDelay: '0.2s' }}>
                        <div className={`w-full ${minimal ? "bg-black/30 backdrop-blur-2xl" : "bg-[#0d0d0d]/90 backdrop-blur-xl"} border border-white/10 rounded-[1.5rem] md:rounded-[2.5rem] p-3 md:p-5 flex flex-col gap-3 md:gap-5 shadow-3xl`}>

                            {/* Top row: image picker + video picker + textarea */}
                            <div className="flex items-start gap-5 px-2">

                                {/* Image upload button */}
                                <div className="relative mt-1.5">
                                    <input
                                        ref={imageFileInputRef}
                                        type="file"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={handleImageFileChange}
                                    />
                                    <button
                                        type="button"
                                        title={uploadedImageUrl ? 'Remover imagem' : 'Enviar imagem para Imagem-para-Vídeo'}
                                        onClick={() => uploadedImageUrl ? clearImageUpload() : imageFileInputRef.current?.click()}
                                        className={`w-10 h-10 shrink-0 rounded-xl border transition-all flex items-center justify-center relative overflow-hidden ${uploadedImageUrl ? 'border-primary/60 bg-primary/10' : 'bg-white/5 border-white/10 hover:bg-white/10 hover:border-primary/40'} group`}
                                    >
                                        {imageUploading ? (
                                            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 z-10">
                                                <div className="w-4 h-4 rounded-full border border-primary/30 border-t-primary animate-spin mb-0.5" />
                                                <span className="text-[8px] font-black text-primary">{imageProgress}%</span>
                                            </div>
                                        ) : null}

                                        {uploadedImageUrl ? (
                                            <img src={uploadedImageUrl} alt="" className={`w-full h-full object-cover rounded-xl ${imageUploading ? 'opacity-40 blur-[2px]' : 'opacity-100'}`} />
                                        ) : !imageUploading && (
                                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted group-hover:text-primary transition-colors">
                                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                                                <circle cx="8.5" cy="8.5" r="1.5" />
                                                <polyline points="21 15 16 10 5 21" />
                                            </svg>
                                        )}
                                    </button>
                                </div>

                                {/* Video upload button */}
                                <div className="relative mt-1.5">
                                    <input
                                        ref={videoFileInputRef}
                                        type="file"
                                        accept="video/*"
                                        className="hidden"
                                        onChange={handleVideoFileChange}
                                    />
                                    <button
                                        type="button"
                                        title={uploadedVideoUrl ? `${uploadedVideoName}, clique para remover` : 'Enviar vídeo para editar (remover marca d’água, trocar cenário, etc.)'}
                                        onClick={() => uploadedVideoUrl ? clearVideoUpload() : videoFileInputRef.current?.click()}
                                        className={`w-10 h-10 shrink-0 rounded-xl border transition-all flex items-center justify-center relative overflow-hidden ${uploadedVideoUrl ? 'border-primary/60 bg-white/5' : 'bg-white/5 border-white/10 hover:bg-white/10 hover:border-primary/40'} group`}
                                    >
                                        {videoUploading ? (
                                            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 z-10">
                                                <div className="w-4 h-4 rounded-full border border-primary/30 border-t-primary animate-spin mb-0.5" />
                                                <span className="text-[8px] font-black text-primary">{videoProgress}%</span>
                                            </div>
                                        ) : uploadedVideoUrl ? (
                                            <video src={uploadedVideoUrl} className={`w-full h-full object-cover rounded-xl ${videoUploading ? 'opacity-40 blur-[2px]' : 'opacity-100'}`} muted />
                                        ) : (
                                            <VideoIconSvg className="text-muted group-hover:text-primary transition-colors" />
                                        )}
                                    </button>
                                </div>

                                {/* Prompt textarea */}
                                <textarea
                                    ref={textareaRef}
                                    value={prompt}
                                    onChange={handlePromptInput}
                                    placeholder={promptPlaceholder}
                                    disabled={promptDisabled}
                                    rows={1}
                                    className="flex-1 bg-transparent border-none text-white text-base md:text-xl placeholder:text-muted focus:outline-none resize-none pt-2.5 leading-relaxed min-h-[40px] max-h-[150px] md:max-h-[250px] overflow-y-auto custom-scrollbar disabled:opacity-40"
                                />
                            </div>

                            {/* Extend banner */}
                            {isExtendMode && (
                                <div className="flex items-center gap-2 px-4 py-2 mx-2 mt-2 bg-primary/10 border border-primary/20 rounded-xl text-xs text-primary">
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                                        <path d="M5 12h14M12 5l7 7-7 7" />
                                    </svg>
                                    <span>Continuando a geração anterior do Seedance 2.0. Adicione um prompt opcional pra guiar a continuação</span>
                                </div>
                            )}

                            {/* Bottom row: controls + generate */}
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 px-2 pt-4 border-t border-white/5">
                                <div className="flex items-center gap-1.5 md:gap-2.5 relative flex-wrap">

                                    {/* Model btn */}
                                    <div className="relative">
                                        <ControlBtn
                                            icon={
                                                <div className="w-5 h-5 bg-primary rounded-md flex items-center justify-center shadow-lg shadow-primary/20">
                                                    <span className="text-[10px] font-black text-black">V</span>
                                                </div>
                                            }
                                            label={selectedModelName}
                                            onClick={toggleDropdown('model')}
                                        />
                                        {openDropdown === 'model' && (
                                            <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-[calc(100vw-3rem)] max-w-xs">
                                                <ModelDropdown
                                                    imageMode={imageMode}
                                                    selectedModel={selectedModel}
                                                    onSelect={handleModelSelect}
                                                    onClose={() => setOpenDropdown(null)}
                                                    v2vIntent={v2vMode ? v2vIntent : null}
                                                />
                                            </div>
                                        )}
                                    </div>

                                    {/* Watermark vs. Edit quick toggle — only shown once a video is
                                        uploaded, so the model list above narrows to match the choice */}
                                    {v2vMode && (
                                        <div className="flex items-center gap-1 bg-white/5 rounded-xl md:rounded-2xl border border-white/5 p-1">
                                            <button
                                                type="button"
                                                onClick={() => selectV2VIntent('watermark')}
                                                className={`px-3 py-1.5 rounded-lg md:rounded-xl text-[11px] font-bold transition-all whitespace-nowrap ${v2vIntent === 'watermark' ? 'bg-primary text-black' : 'text-white/60 hover:text-white'}`}
                                            >
                                                🧹 Marca d'água
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => selectV2VIntent('edit')}
                                                className={`px-3 py-1.5 rounded-lg md:rounded-xl text-[11px] font-bold transition-all whitespace-nowrap ${v2vIntent === 'edit' ? 'bg-primary text-black' : 'text-white/60 hover:text-white'}`}
                                            >
                                                ✏️ Editar vídeo
                                            </button>
                                        </div>
                                    )}

                                    {/* Aspect ratio btn */}
                                    {showAr && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /></svg>}
                                                label={selectedAr}
                                                onClick={toggleDropdown('ar')}
                                            />
                                            {openDropdown === 'ar' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-52 max-w-[240px]">
                                                    <div className="text-[10px] font-bold text-muted uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Proporção</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getCurrentAspectRatios(selectedModel).map(r => (
                                                            <div
                                                                key={r}
                                                                className="flex items-center justify-between p-3.5 hover:bg-white/5 rounded-2xl cursor-pointer transition-all group"
                                                                onClick={(e) => { e.stopPropagation(); setSelectedAr(r); setOpenDropdown(null); }}
                                                            >
                                                                <div className="flex items-center gap-4">
                                                                    <div className="w-6 h-6 border-2 border-white/20 rounded-md shadow-inner flex items-center justify-center group-hover:border-primary/50 transition-colors">
                                                                        <div className="w-3 h-3 bg-white/10 rounded-sm" />
                                                                    </div>
                                                                    <span className="text-xs font-bold text-white opacity-80 group-hover:opacity-100 transition-opacity">{r}</span>
                                                                </div>
                                                                {selectedAr === r && <CheckSvg />}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Duration btn */}
                                    {showDuration && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>}
                                                label={`${selectedDuration}s`}
                                                onClick={toggleDropdown('duration')}
                                            />
                                            {openDropdown === 'duration' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-52 max-w-[240px]">
                                                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Duração</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getCurrentDurations(selectedModel).map(d => (
                                                            <DropdownItem key={d} label={`${d}s`} selected={selectedDuration === d} onClick={(e) => { e.stopPropagation(); setSelectedDuration(d); setOpenDropdown(null); }} />
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Resolution btn */}
                                    {showResolution && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><path d="M6 2L3 6v15a2 2 0 002 2h14a2 2 0 002-2V6l-3-4H6z" /></svg>}
                                                label={selectedResolution || '720p'}
                                                onClick={toggleDropdown('resolution')}
                                            />
                                            {openDropdown === 'resolution' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-52 max-w-[240px]">
                                                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Resolução</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getCurrentResolutions(selectedModel).map(r => (
                                                            <DropdownItem key={r} label={r} selected={selectedResolution === r} onClick={(e) => { e.stopPropagation(); setSelectedResolution(r); setOpenDropdown(null); }} />
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Quality btn */}
                                    {showQuality && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" /></svg>}
                                                label={selectedQuality || 'básica'}
                                                onClick={toggleDropdown('quality')}
                                            />
                                            {openDropdown === 'quality' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-52 max-w-[240px]">
                                                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Qualidade</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getQualitiesForModel(getCurrentModels(), selectedModel).map(q => (
                                                            <DropdownItem key={q} label={q} selected={selectedQuality === q} onClick={(e) => { e.stopPropagation(); setSelectedQuality(q); setOpenDropdown(null); }} />
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Mode btn */}
                                    {showMode && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>}
                                                label={selectedMode || 'normal'}
                                                onClick={toggleDropdown('mode')}
                                            />
                                            {openDropdown === 'mode' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-52 max-w-[240px]">
                                                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Modo</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getModesForModel(selectedModel).map(m => (
                                                            <DropdownItem key={m} label={m} selected={selectedMode === m} onClick={(e) => { e.stopPropagation(); setSelectedMode(m); setOpenDropdown(null); }} />
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    {/* Effect type btn (effects-family i2v models: VFX, AI Video Effects, Video Effects) */}
                                    {showEffectName && (
                                        <div className="relative">
                                            <ControlBtn
                                                icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="opacity-60 text-secondary"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" /></svg>}
                                                label={selectedEffectName || 'Escolher efeito'}
                                                onClick={toggleDropdown('effect')}
                                            />
                                            {openDropdown === 'effect' && (
                                                <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-64 max-w-[280px] max-h-80 overflow-y-auto">
                                                    <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Efeito</div>
                                                    <div className="flex flex-col gap-1">
                                                        {getEffectNamesForModel(getCurrentModels(), selectedModel).map(n => (
                                                            <DropdownItem key={n} label={n} selected={selectedEffectName === n} onClick={(e) => { e.stopPropagation(); setSelectedEffectName(n); setOpenDropdown(null); }} />
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Personagem btn — reaproveita uma foto de referência salva
                                        (mantém o rosto) ou salva a foto enviada agora como novo
                                        personagem. */}
                                    <div className="relative">
                                        <ControlBtn
                                            icon={<span className="text-sm">👤</span>}
                                            label={characters.find(c => c.id === selectedCharacterId)?.name || 'Personagem'}
                                            onClick={toggleDropdown('personagem')}
                                        />
                                        {openDropdown === 'personagem' && (
                                            <div ref={dropdownRef} onClick={e => e.stopPropagation()} className="absolute bottom-[calc(100%+8px)] left-0 z-50 bg-[#0d0d0d] rounded-3xl p-3 border border-white/10 flex flex-col w-64 max-w-[280px] max-h-80 overflow-y-auto">
                                                <div className="text-[10px] font-bold text-secondary uppercase tracking-widest px-3 py-2 border-b border-white/5 mb-2">Meus personagens</div>
                                                {characters.length === 0 && (
                                                    <div className="text-xs text-secondary px-3 py-2">Nenhum personagem salvo ainda.</div>
                                                )}
                                                <div className="flex flex-col gap-1">
                                                    {characters.map(c => (
                                                        <div key={c.id} className="flex items-center gap-2 p-2 rounded-2xl hover:bg-white/5 group/char">
                                                            <button type="button" onClick={() => handleSelectCharacter(c)} className="flex items-center gap-2 flex-1 text-left min-w-0">
                                                                <img src={c.reference_image_url} alt={c.name} className="w-8 h-8 rounded-lg object-cover flex-shrink-0" />
                                                                <span className={`text-xs font-bold truncate ${c.id === selectedCharacterId ? 'text-primary' : 'text-white opacity-80'}`}>{c.name}</span>
                                                            </button>
                                                            <button type="button" onClick={() => handleDeleteCharacter(c)} className="opacity-0 group-hover/char:opacity-100 text-muted hover:text-primary text-sm px-1 transition-opacity" title="Excluir personagem">×</button>
                                                        </div>
                                                    ))}
                                                </div>
                                                <div className="border-t border-white/5 mt-2 pt-2">
                                                    <button
                                                        type="button"
                                                        onClick={handleSaveCurrentAsCharacter}
                                                        disabled={!uploadedImageUrl}
                                                        className="w-full text-left text-xs font-bold text-primary px-3 py-2 rounded-2xl hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                                                    >
                                                        + Salvar foto enviada como personagem
                                                    </button>
                                                    {!uploadedImageUrl && (
                                                        <div className="text-[11px] text-muted px-3 pb-1">Envie 1 foto de referência pra poder salvar.</div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Generate button */}
                                <div className="flex flex-col items-end gap-1.5 w-full sm:w-auto">
                                    <button
                                        type="button"
                                        onClick={handleGenerate}
                                        disabled={generating}
                                        className="bg-primary text-black px-6 md:px-8 py-3 md:py-3.5 rounded-xl md:rounded-[1.5rem] font-black text-sm md:text-base hover:shadow-glow hover:scale-105 active:scale-95 transition-all flex items-center justify-center gap-2.5 w-full sm:w-auto shadow-lg disabled:opacity-60 disabled:scale-100"
                                    >
                                        {generating ? (
                                            <><span className="animate-spin inline-block text-black">◌</span> Gerando...</>
                                        ) : generateError ? (
                                            `Erro: ${generateError}`
                                        ) : (
                                            'Gerar ✨'
                                        )}
                                    </button>
                                    {generating && <GeneratingHint generating={generating} kind="video" />}
                                </div>
                            </div>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
