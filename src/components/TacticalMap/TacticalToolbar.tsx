import React, { useState, useRef, useEffect } from 'react';
import {
  TacticalState,
  TacticalLayer,
  RoleplayScene,
} from '../../types/tactical';
import {
  MousePointer,
  Ruler,
  CircleDot,
  Eye,
  EyeOff,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RotateCw,
  Sliders,
  Map as MapIcon,
  ShieldAlert,
  Upload,
  Grid,
  Users,
  Check,
  X,
  Sun,
  Moon,
  Trash2,
  Square,
  Circle,
  Pentagon,
  Plus,
  Minus,
  FileImage,
  StickyNote,
  MapPin,
  Pencil,
} from 'lucide-react';
import { rotateTacticalState90, clampHexSize } from '../../utils/tacticalMath';
import { UserAccount } from '../../types/rpg';
import { ConfirmModal } from '../ConfirmModal';

export type TacticalToolMode = 'select' | 'ruler' | 'area' | 'fog' | 'pin';

interface TacticalToolbarProps {
  tacticalState: TacticalState;
  zoom?: number;
  onUpdateTacticalState: (updated: Partial<TacticalState>) => void;
  activeTool: TacticalToolMode;
  onSelectTool: (tool: TacticalToolMode) => void;
  onResetView: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onClearMarkers: () => void;
  onAutoPlaceTokens: () => void;
  onOpenTokensModal?: () => void;
  tokensCount?: number;
  currentUserRole: string;
  onOpenPlayerPermissions?: () => void;
  editorCount?: number;
  users?: UserAccount[];
  editorUserIds?: string[];
  onTogglePlayerPermission?: (userId: string) => void;
  onSetAllPlayerPermissions?: (allow: boolean) => void;
  fogBrushMode?: 'reveal' | 'hide';
  onSetFogBrushMode?: (mode: 'reveal' | 'hide') => void;
  fogShape?: 'rect' | 'circle' | 'polygon';
  onSetFogShape?: (shape: 'rect' | 'circle' | 'polygon') => void;
  fogCircleRadius?: number;
  onSetFogCircleRadius?: (radius: number) => void;
  fogPolyPointsCount?: number;
  onCloseFogPolygon?: () => void;
  onUndoFogPolyPoint?: () => void;
  onCancelFogPolygon?: () => void;
  onRevealAllFog?: () => void;
  onHideAllFog?: () => void;
  rulerMode?: 'free' | 'fixed';
  onSetRulerMode?: (mode: 'free' | 'fixed') => void;
  rulerType?: 'line' | 'blast' | 'fixed';
  onSetRulerType?: (type: 'line' | 'blast' | 'fixed') => void;
  rulerVisibility?: 'private' | 'public';
  onSetRulerVisibility?: (visibility: 'private' | 'public') => void;
  rulerDuration?: 'instant' | 'fixed';
  onSetRulerDuration?: (duration: 'instant' | 'fixed') => void;
  rulerFixedYards?: number;
  onSetRulerFixedYards?: (yards: number) => void;
  onFixRulerMarker?: () => void;
  onClearRulerMarkers?: () => void;
  hasActiveRuler?: boolean;
  areaRadius?: number;
  onSetAreaRadius?: (radius: number) => void;
  areaColor?: string;
  onSetAreaColor?: (color: string) => void;
  onClearAreaMarkers?: () => void;
  keepMeasurementsOnMap?: boolean;
  onSetKeepMeasurementsOnMap?: (keep: boolean) => void;
  activeRulerMarkersCount?: number;
  onOpenPropsModal?: () => void;
  propsCount?: number;
  onOpenNewNoteModal?: () => void;
  notesCount?: number;
  pinsCount?: number;
  isLogCollapsed?: boolean;
  onToggleLogCollapse?: () => void;
  isRoleplayMode?: boolean;
}

export const TacticalToolbar: React.FC<TacticalToolbarProps> = React.memo(({
  tacticalState,
  zoom,
  onUpdateTacticalState,
  activeTool,
  onSelectTool,
  onResetView,
  onZoomIn,
  onZoomOut,
  onOpenTokensModal,
  tokensCount,
  currentUserRole,
  fogBrushMode = 'reveal',
  onSetFogBrushMode,
  fogShape = 'rect',
  onSetFogShape,
  fogCircleRadius = 5,
  onSetFogCircleRadius,
  fogPolyPointsCount = 0,
  onCloseFogPolygon,
  onUndoFogPolyPoint,
  onCancelFogPolygon,
  onRevealAllFog,
  onHideAllFog,
  rulerType = 'line',
  onSetRulerType,
  rulerVisibility = 'private',
  onSetRulerVisibility,
  rulerDuration = 'instant',
  onSetRulerDuration,
  areaRadius = 3,
  onSetAreaRadius,
  onOpenNewNoteModal,
  notesCount = 0,
  pinsCount = 0,
  isRoleplayMode = false,
}) => {
  const [mapConfigOpen, setMapConfigOpen] = useState(false);
  const [fogConfirmAction, setFogConfirmAction] = useState<'reveal-all' | 'hide-all' | null>(null);
  const [sliderBaseWidth, setSliderBaseWidth] = useState<number | null>(null);
  const [sliderBaseHexSize, setSliderBaseHexSize] = useState<number | null>(null);
  const [customUrlInput, setCustomUrlInput] = useState(tacticalState.customImageUrl || '');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const roleplayFileInputRef = useRef<HTMLInputElement>(null);
  const [newSceneName, setNewSceneName] = useState('');
  const [newSceneUrl, setNewSceneUrl] = useState('');
  const [editingSceneId, setEditingSceneId] = useState<string | null>(null);
  const [editingSceneName, setEditingSceneName] = useState('');
  const [sceneToDelete, setSceneToDelete] = useState<RoleplayScene | null>(null);

  const roleplayScenes = Array.isArray(tacticalState.roleplayScenes) ? tacticalState.roleplayScenes : [];
  const activeRoleplaySceneId = tacticalState.activeRoleplaySceneId || roleplayScenes[0]?.id;

  const handleAddRoleplayScene = (imageUrl: string, name: string, width?: number, height?: number) => {
    const trimmedUrl = imageUrl.trim();
    if (!trimmedUrl) return;
    const cleanName = name.trim() || `Imagem ${roleplayScenes.length + 1}`;
    const newScene: RoleplayScene = {
      id: `scene-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      imageUrl: trimmedUrl,
      imageWidth: width || 1600,
      imageHeight: height || 1200,
      fogMask: { base: 'revealed', ops: [] },
      pins: [],
      notes: [],
    };
    onUpdateTacticalState({
      roleplayScenes: [...roleplayScenes, newScene],
      activeRoleplaySceneId: newScene.id,
    });
    setNewSceneName('');
    setNewSceneUrl('');
  };

  const handleSelectRoleplayScene = (sceneId: string) => {
    if (sceneId === activeRoleplaySceneId) return;
    onUpdateTacticalState({ activeRoleplaySceneId: sceneId });
  };

  const handleCommitRenameScene = (sceneId: string) => {
    const trimmed = editingSceneName.trim();
    if (trimmed) {
      const updatedScenes = roleplayScenes.map((s) =>
        s.id === sceneId ? { ...s, name: trimmed } : s
      );
      onUpdateTacticalState({ roleplayScenes: updatedScenes });
    }
    setEditingSceneId(null);
    setEditingSceneName('');
  };

  const handleConfirmDeleteScene = () => {
    if (!sceneToDelete) return;
    const remaining = roleplayScenes.filter((s) => s.id !== sceneToDelete.id);
    const nextActiveId =
      activeRoleplaySceneId === sceneToDelete.id
        ? remaining[0]?.id
        : activeRoleplaySceneId;
    onUpdateTacticalState({
      roleplayScenes: remaining,
      activeRoleplaySceneId: nextActiveId,
    });
    setSceneToDelete(null);
  };

  // Estados locais com debounce para os sliders (evita 60Hz de setState em App.tsx + localStorage + sync)
  const [draftMapW, setDraftMapW] = useState<number | null>(null);
  const [draftHexSize, setDraftHexSize] = useState<number | null>(null);
  const [draftGridOpacity, setDraftGridOpacity] = useState<number | null>(null);

  const mapWidthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hexSizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gridOpacityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setDraftMapW(null);
  }, [tacticalState.mapImageWidth]);

  useEffect(() => {
    setDraftHexSize(null);
  }, [tacticalState.hexSize]);

  useEffect(() => {
    setDraftGridOpacity(null);
  }, [tacticalState.gridOpacity]);

  useEffect(() => {
    return () => {
      if (mapWidthTimerRef.current) clearTimeout(mapWidthTimerRef.current);
      if (hexSizeTimerRef.current) clearTimeout(hexSizeTimerRef.current);
      if (gridOpacityTimerRef.current) clearTimeout(gridOpacityTimerRef.current);
    };
  }, []);

  const commitMapWidth = (newW: number, mapAspect: number) => {
    const safeW = Math.max(200, Math.min(10000, Math.round(newW)));
    const safeH = Math.max(150, Math.round(safeW / (mapAspect || 1.428)));
    onUpdateTacticalState({
      mapImageWidth: safeW,
      mapImageHeight: safeH,
    });
  };

  const scheduleMapWidthUpdate = (newW: number, mapAspect: number) => {
    setDraftMapW(newW);
    if (mapWidthTimerRef.current) clearTimeout(mapWidthTimerRef.current);
    mapWidthTimerRef.current = setTimeout(() => {
      mapWidthTimerRef.current = null;
      commitMapWidth(newW, mapAspect);
    }, 120);
  };

  const flushMapWidthUpdate = (mapAspect: number) => {
    if (mapWidthTimerRef.current) {
      clearTimeout(mapWidthTimerRef.current);
      mapWidthTimerRef.current = null;
      if (draftMapW !== null) {
        commitMapWidth(draftMapW, mapAspect);
      }
    }
  };

  const scheduleHexSizeUpdate = (newHex: number) => {
    const safeHex = clampHexSize(newHex);
    setDraftHexSize(safeHex);
    if (hexSizeTimerRef.current) clearTimeout(hexSizeTimerRef.current);
    hexSizeTimerRef.current = setTimeout(() => {
      hexSizeTimerRef.current = null;
      onUpdateTacticalState({ hexSize: safeHex });
    }, 120);
  };

  const flushHexSizeUpdate = () => {
    if (hexSizeTimerRef.current) {
      clearTimeout(hexSizeTimerRef.current);
      hexSizeTimerRef.current = null;
      if (draftHexSize !== null) {
        onUpdateTacticalState({ hexSize: clampHexSize(draftHexSize) });
      }
    }
  };

  const scheduleGridOpacityUpdate = (newOpacity: number) => {
    setDraftGridOpacity(newOpacity);
    if (gridOpacityTimerRef.current) clearTimeout(gridOpacityTimerRef.current);
    gridOpacityTimerRef.current = setTimeout(() => {
      gridOpacityTimerRef.current = null;
      onUpdateTacticalState({ gridOpacity: newOpacity });
    }, 120);
  };

  const flushGridOpacityUpdate = () => {
    if (gridOpacityTimerRef.current) {
      clearTimeout(gridOpacityTimerRef.current);
      gridOpacityTimerRef.current = null;
      if (draftGridOpacity !== null) {
        onUpdateTacticalState({ gridOpacity: draftGridOpacity });
      }
    }
  };

  const isMaster = currentUserRole === 'mestre';
  const activeLayer: TacticalLayer = tacticalState.activeLayer || 'tokens';

  return (
    <div
      id="tactical-top-toolbar-container"
      className="flex flex-col gap-1.5 pointer-events-auto"
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseMove={(e) => e.stopPropagation()}
    >
      <div className="bg-slate-900/95 backdrop-blur-md border border-slate-800 rounded-xl p-1.5 shadow-xl flex flex-col gap-1.5 z-20">
        {/* LINHA ÚNICA: CAMADAS + FERRAMENTAS + CONFIG. MAPA + ZOOM + TOKENS */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
        {/* Seletor de Camadas (Mapa, Tokens, Mestre) */}
        {isMaster && (
          <div className="flex items-center gap-0.5 bg-slate-950 p-0.5 rounded-lg border border-slate-800 shadow-inner">
            <span className="text-[9px] text-slate-500 uppercase font-mono font-bold px-1 select-none">
              Camada:
            </span>
            <button
              onClick={() => {
                onUpdateTacticalState({ activeLayer: 'map' });
                onSelectTool('select');
              }}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                activeLayer === 'map'
                  ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                  : 'text-slate-400 hover:text-white hover:bg-slate-850'
              }`}
              title={
                isRoleplayMode
                  ? 'Nível 1: Camada do Mapa (Carregar e selecionar imagens do Roleplay)'
                  : 'Nível 1: Camada do Mapa (Imagem base, alinhamento do grid e áreas ocultas)'
              }
            >
              <MapIcon size={13} />
              <span>1. Mapa</span>
            </button>

            <button
              onClick={() => {
                onUpdateTacticalState({ activeLayer: 'tokens' });
                onSelectTool('select');
              }}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                activeLayer === 'tokens'
                  ? 'bg-emerald-600 text-white font-bold shadow-sm'
                  : 'text-slate-400 hover:text-white hover:bg-slate-850'
              }`}
              title="Nível 2: Camada de Jogadores (Visão real dos Jogadores: combatentes e tokens públicos)"
            >
              <Users size={13} />
              <span>2. Jogadores</span>
            </button>

            <button
              onClick={() => {
                onUpdateTacticalState({ activeLayer: 'gm' });
                onSelectTool('select');
              }}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                activeLayer === 'gm'
                  ? 'bg-purple-600 text-white font-bold shadow-sm'
                  : 'text-slate-400 hover:text-white hover:bg-slate-850'
              }`}
              title="Nível 3: Camada do Mestre (Visão do Mestre: tokens secretos, áreas ocultas translúcidas e marcações do GM)"
            >
              <ShieldAlert size={13} />
              <span>3. Mestre (GM)</span>
            </button>
          </div>
        )}

        {/* Ferramentas do Tabuleiro */}
        <div className="flex items-center gap-0.5 bg-slate-950/80 p-0.5 rounded-lg border border-slate-800">
          <button
            onClick={() => onSelectTool('select')}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
              activeTool === 'select'
                ? 'bg-amber-500 text-slate-950 shadow-sm font-bold'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
            title={
              isRoleplayMode
                ? 'Navegar pelo mapa e selecionar ou mover pins e lembretes'
                : 'Selecionar e mover combatentes (arraste os tokens pelo mapa)'
            }
          >
            <MousePointer size={13} />
            <span>Mover</span>
          </button>

          {!isRoleplayMode && (
            <button
              onClick={() => onSelectTool('ruler')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                activeTool === 'ruler'
                  ? 'bg-amber-500 text-slate-950 shadow-sm font-bold'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
              title="Régua Tática de Distância, Áreas de Efeito e Alcance GURPS"
            >
              <Ruler size={13} />
              <span>Medir</span>
            </button>
          )}

          {isMaster && (
            <>
              <button
                type="button"
                onClick={() => onSelectTool(activeTool === 'pin' ? 'select' : 'pin')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                  activeTool === 'pin'
                    ? 'bg-sky-500 text-slate-950 shadow-sm font-bold'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
                title="Colocar Pin no mapa (clique no local desejado para adicionar)"
              >
                <MapPin size={13} />
                <span>Pin</span>
                {pinsCount > 0 && (
                  <span
                    className={`text-[10px] px-1 rounded-full font-mono font-bold ${
                      activeTool === 'pin'
                        ? 'bg-slate-950/20 text-slate-950'
                        : 'bg-sky-500/20 text-sky-300'
                    }`}
                  >
                    {pinsCount}
                  </span>
                )}
              </button>

              {activeLayer === 'map' ? (
                <>
                  <button
                    onClick={() => {
                      onSelectTool('fog');
                      onSetFogBrushMode?.('hide');
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                      activeTool === 'fog' && fogBrushMode === 'hide'
                        ? 'bg-rose-600 text-white shadow-sm font-bold'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                    title="Ocultar na névoa de guerra (cobre o mapa para os jogadores)"
                  >
                    <EyeOff size={13} />
                    <span>Ocultar</span>
                  </button>

                  <button
                    onClick={() => {
                      onSelectTool('fog');
                      onSetFogBrushMode?.('reveal');
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                      activeTool === 'fog' && fogBrushMode === 'reveal'
                        ? 'bg-emerald-600 text-white shadow-sm font-bold'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                    title="Revelar na névoa de guerra (libera a visão para os jogadores)"
                  >
                    <Eye size={13} />
                    <span>Revelar</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => {
                      onSelectTool('fog');
                      onSetFogBrushMode?.('hide');
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                      activeTool === 'fog' && fogBrushMode === 'hide'
                        ? 'bg-rose-600 text-white shadow-sm font-bold'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                    title="Ocultar na névoa de guerra"
                  >
                    <EyeOff size={13} />
                    <span>Ocultar</span>
                  </button>

                  <button
                    onClick={() => {
                      onSelectTool('fog');
                      onSetFogBrushMode?.('reveal');
                    }}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold transition-all ${
                      activeTool === 'fog' && fogBrushMode === 'reveal'
                        ? 'bg-emerald-600 text-white shadow-sm font-bold'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                    title="Revelar na névoa de guerra"
                  >
                    <Eye size={13} />
                    <span>Revelar</span>
                  </button>
                </>
              )}
            </>
          )}
        </div>

        {/* Opções na Camada 3. Mestre (GM): botão para criar Lembrete no mapa */}
        {isMaster && activeLayer === 'gm' && (
          <button
            type="button"
            onClick={onOpenNewNoteModal}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer bg-purple-600/20 hover:bg-purple-600/35 text-purple-200 border border-purple-500/40 active:scale-95"
            title="Criar um lembrete sutil no mapa (visível apenas para o Mestre)"
          >
            <StickyNote size={13} className="text-purple-300" />
            <span>Lembrete</span>
            {notesCount > 0 && (
              <span className="text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold bg-purple-500/25 text-purple-200 border border-purple-400/30">
                {notesCount}
              </span>
            )}
          </button>
        )}

        {/* Opções na Camada 1. Mapa: no modo Roleplay exibe apenas gestão de imagens; em combate exibe Config. Mapa e Grid */}
        {isMaster && activeLayer === 'map' && isRoleplayMode && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setMapConfigOpen((prev) => !prev)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer ${
                mapConfigOpen
                  ? 'bg-amber-500 text-slate-950 font-bold border border-amber-500'
                  : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40'
              }`}
              title="Carregar e selecionar qual imagem exibir no modo Roleplay"
            >
              <FileImage size={13} />
              <span>Imagens</span>
              {roleplayScenes.length > 0 && (
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
                    mapConfigOpen
                      ? 'bg-slate-950/20 text-slate-950'
                      : 'bg-amber-500/20 text-amber-200 border border-amber-400/30'
                  }`}
                >
                  {roleplayScenes.length}
                </span>
              )}
            </button>

            {mapConfigOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => {
                    setMapConfigOpen(false);
                    setEditingSceneId(null);
                  }}
                  onWheel={(e) => e.stopPropagation()}
                />
                <div
                  className="absolute top-full left-0 mt-2 w-96 max-w-[95vw] bg-slate-950 border border-amber-500/50 rounded-2xl shadow-2xl p-4 z-50 text-xs space-y-4 max-h-[85vh] overflow-y-auto"
                  onWheel={(e) => e.stopPropagation()}
                >
                  {/* Cabeçalho */}
                  <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-slate-200 font-bold">
                    <span className="flex items-center gap-1.5 text-amber-400 text-sm">
                      <FileImage size={15} /> Imagens do Roleplay
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMapConfigOpen(false);
                        setEditingSceneId(null);
                      }}
                      className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
                    >
                      <X size={15} />
                    </button>
                  </div>

                  {/* SEÇÃO 1: LISTA DE IMAGENS CARREGADAS */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wide">
                        Imagens Carregadas ({roleplayScenes.length})
                      </span>
                      <span className="text-[10px] text-slate-500">
                        Clique para exibir na mesa
                      </span>
                    </div>

                    {roleplayScenes.length === 0 ? (
                      <div className="p-4 text-center rounded-xl border border-dashed border-slate-800 bg-slate-900/50 text-slate-400 text-xs">
                        Nenhuma imagem carregada ainda. Adicione uma imagem abaixo para exibir no modo Roleplay.
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
                        {roleplayScenes.map((scene) => {
                          const isActive = scene.id === activeRoleplaySceneId;
                          const isEditing = editingSceneId === scene.id;
                          const scenePinsCount = Array.isArray(scene.pins) ? scene.pins.length : 0;
                          const sceneNotesCount = Array.isArray(scene.notes) ? scene.notes.length : 0;

                          return (
                            <div
                              key={scene.id}
                              className={`flex items-center gap-2.5 p-2 rounded-xl border transition-all ${
                                isActive
                                  ? 'bg-amber-500/15 border-amber-500/60 shadow-sm'
                                  : 'bg-slate-900/80 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleSelectRoleplayScene(scene.id)}
                                className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                                title={isActive ? 'Imagem em exibição' : `Exibir "${scene.name}"`}
                              >
                                <div className="w-12 h-9 rounded-lg overflow-hidden bg-slate-950 border border-slate-800 shrink-0 flex items-center justify-center">
                                  <img
                                    src={scene.imageUrl}
                                    alt={scene.name}
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  {isEditing ? (
                                    <div
                                      className="flex items-center gap-1"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="text"
                                        value={editingSceneName}
                                        onChange={(e) => setEditingSceneName(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') handleCommitRenameScene(scene.id);
                                          if (e.key === 'Escape') {
                                            setEditingSceneId(null);
                                            setEditingSceneName('');
                                          }
                                        }}
                                        autoFocus
                                        className="w-full bg-slate-950 border border-amber-500 rounded px-1.5 py-0.5 text-xs text-white focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleCommitRenameScene(scene.id)}
                                        className="p-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded"
                                        title="Salvar nome"
                                      >
                                        <Check size={11} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingSceneId(null);
                                          setEditingSceneName('');
                                        }}
                                        className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded"
                                        title="Cancelar"
                                      >
                                        <X size={11} />
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="flex items-center gap-1.5">
                                        <span
                                          className={`text-xs font-bold truncate ${
                                            isActive ? 'text-amber-300' : 'text-slate-200'
                                          }`}
                                        >
                                          {scene.name}
                                        </span>
                                        {isActive && (
                                          <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-amber-500 text-slate-950 font-bold uppercase shrink-0">
                                            Exibindo
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                                        <span className="flex items-center gap-0.5">
                                          <MapPin size={10} className="text-sky-400" />
                                          {scenePinsCount} {scenePinsCount === 1 ? 'pin' : 'pins'}
                                        </span>
                                        {sceneNotesCount > 0 && (
                                          <span className="flex items-center gap-0.5">
                                            <StickyNote size={10} className="text-purple-400" />
                                            {sceneNotesCount}
                                          </span>
                                        )}
                                      </div>
                                    </>
                                  )}
                                </div>
                              </button>

                              {!isEditing && (
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingSceneId(scene.id);
                                      setEditingSceneName(scene.name);
                                    }}
                                    className="p-1.5 text-slate-400 hover:text-amber-300 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                                    title="Renomear imagem"
                                  >
                                    <Pencil size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSceneToDelete(scene);
                                    }}
                                    className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-950/50 rounded-lg transition-colors cursor-pointer"
                                    title="Excluir imagem"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* SEÇÃO 2: ADICIONAR NOVA IMAGEM */}
                  <div className="space-y-2.5 p-3 bg-slate-900/80 border border-slate-800 rounded-xl">
                    <span className="font-bold text-slate-200 flex items-center gap-1.5 text-xs">
                      <Upload size={13} className="text-amber-400" /> Adicionar Nova Imagem
                    </span>

                    <input
                      type="text"
                      value={newSceneName}
                      onChange={(e) => setNewSceneName(e.target.value)}
                      placeholder="Nome da imagem (opcional, ex: Taverna do Cão)"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
                    />

                    <input
                      ref={roleplayFileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const defaultNameFromFile = file.name.replace(/\.[^/.]+$/, '');
                        const chosenName = newSceneName.trim() || defaultNameFromFile;
                        const reader = new FileReader();
                        reader.onload = (event) => {
                          const dataUrl = event.target?.result as string;
                          if (!dataUrl) return;
                          const img = new Image();
                          img.onload = () => {
                            handleAddRoleplayScene(
                              dataUrl,
                              chosenName,
                              img.naturalWidth,
                              img.naturalHeight
                            );
                          };
                          img.onerror = () => {
                            handleAddRoleplayScene(dataUrl, chosenName, 1600, 1200);
                          };
                          img.src = dataUrl;
                        };
                        reader.readAsDataURL(file);
                        if (roleplayFileInputRef.current) roleplayFileInputRef.current.value = '';
                      }}
                      className="hidden"
                    />

                    <button
                      type="button"
                      onClick={() => roleplayFileInputRef.current?.click()}
                      className="w-full py-2 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm transition-transform active:scale-95 cursor-pointer"
                    >
                      <Upload size={14} />
                      <span>Fazer Upload do Computador</span>
                    </button>

                    <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                      <span className="text-[10px] text-slate-400 block font-semibold">
                        Ou insira um link de imagem da Web:
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={newSceneUrl}
                          onChange={(e) => setNewSceneUrl(e.target.value)}
                          placeholder="https://exemplo.com/imagem.jpg"
                          className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const url = newSceneUrl.trim();
                            if (!url) return;
                            const chosenName = newSceneName.trim() || `Imagem ${roleplayScenes.length + 1}`;
                            const img = new Image();
                            img.onload = () => {
                              handleAddRoleplayScene(url, chosenName, img.naturalWidth, img.naturalHeight);
                            };
                            img.onerror = () => {
                              handleAddRoleplayScene(url, chosenName, 1600, 1200);
                            };
                            img.src = url;
                          }}
                          className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold rounded-lg text-xs cursor-pointer"
                        >
                          Adicionar
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* Opções na Camada 1. Mapa: botão Configuração do Mapa e Grid (na mesma linha) */}
        {isMaster && activeLayer === 'map' && !isRoleplayMode && (
          <div className="relative">
            <button
              onClick={() => {
                const next = !mapConfigOpen;
                if (next) {
                  setSliderBaseWidth(tacticalState.mapImageWidth || 2000);
                  setSliderBaseHexSize(tacticalState.hexSize || 38);
                  onUpdateTacticalState({ mapImageLocked: false });
                } else {
                  onUpdateTacticalState({ mapImageLocked: true });
                }
                setMapConfigOpen(next);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer ${
                mapConfigOpen
                  ? 'bg-amber-500 text-slate-950 font-bold border border-amber-500'
                  : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40'
              }`}
              title="Configuração do Mapa e Grid"
            >
              <Sliders size={13} />
              <span>Config. Mapa</span>
            </button>

            {mapConfigOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => {
                    setMapConfigOpen(false);
                    onUpdateTacticalState({ mapImageLocked: true });
                  }}
                  onWheel={(e) => e.stopPropagation()}
                />
                <div
                  className="absolute top-full left-0 mt-2 w-96 max-w-[95vw] bg-slate-950 border border-amber-500/50 rounded-2xl shadow-2xl p-4 z-50 text-xs space-y-4 max-h-[85vh] overflow-y-auto"
                  onWheel={(e) => e.stopPropagation()}
                >
                  {/* Cabeçalho */}
                  <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-slate-200 font-bold">
                    <span className="flex items-center gap-1.5 text-amber-400 text-sm">
                      <Sliders size={15} /> Configuração do Mapa & Grid
                    </span>
                    <button
                      onClick={() => {
                        setMapConfigOpen(false);
                        onUpdateTacticalState({ mapImageLocked: true });
                      }}
                      className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
                    >
                      <X size={15} />
                    </button>
                  </div>

                  {/* SEÇÃO 1: IMAGEM DE FUNDO (UPLOAD E URL) */}
                  <div className="space-y-2.5 p-3 bg-slate-900/80 border border-slate-800 rounded-xl">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-200 flex items-center gap-1.5 text-xs">
                        <Upload size={13} className="text-amber-400" /> Imagem de Fundo do Mapa
                      </span>
                      {tacticalState.backgroundKey === 'custom' && (
                        <span className="text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.2 rounded font-mono font-bold">
                          Personalizada
                        </span>
                      )}
                    </div>

                    {/* Botão de Upload de Arquivo Local */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = (event) => {
                          const dataUrl = event.target?.result as string;
                          if (dataUrl) {
                            const img = new Image();
                            img.onload = () => {
                              setSliderBaseWidth(img.naturalWidth);
                              onUpdateTacticalState({
                                backgroundKey: 'custom',
                                customImageUrl: dataUrl,
                                mapImageWidth: img.naturalWidth,
                                mapImageHeight: img.naturalHeight,
                                mapImageX: 0,
                                mapImageY: 0,
                                mapRotation: 0,
                              });
                            };
                            img.src = dataUrl;
                          }
                        };
                        reader.readAsDataURL(file);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="hidden"
                    />

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex-1 py-2 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm transition-transform active:scale-95"
                      >
                        <Upload size={14} />
                        <span>Fazer Upload do Computador</span>
                      </button>
                    </div>

                    {/* Ou Link da Internet */}
                    <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                      <span className="text-[10px] text-slate-400 block font-semibold">
                        Ou insira um link de imagem da Web:
                      </span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={customUrlInput}
                          onChange={(e) => setCustomUrlInput(e.target.value)}
                          placeholder="https://exemplo.com/mapa.jpg"
                          className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!customUrlInput.trim()) return;
                            const img = new Image();
                            img.onload = () => {
                              setSliderBaseWidth(img.naturalWidth);
                              onUpdateTacticalState({
                                backgroundKey: 'custom',
                                customImageUrl: customUrlInput.trim(),
                                mapImageWidth: img.naturalWidth,
                                mapImageHeight: img.naturalHeight,
                                mapImageX: 0,
                                mapImageY: 0,
                                mapRotation: 0,
                              });
                            };
                            img.onerror = () => {
                              onUpdateTacticalState({
                                backgroundKey: 'custom',
                                customImageUrl: customUrlInput.trim(),
                              });
                            };
                            img.src = customUrlInput.trim();
                          }}
                          className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold rounded-lg text-xs"
                        >
                          Aplicar
                        </button>
                      </div>
                    </div>

                    {/* Informações da Imagem Carregada e Ajuste de Tamanho (Mantendo Proporção) */}
                    {(() => {
                      const curMapW = tacticalState.mapImageWidth || 2000;
                      const curMapH = tacticalState.mapImageHeight || 1400;
                      const mapAspect = curMapW / curMapH;
                      const displayMapW = draftMapW !== null ? draftMapW : curMapW;
                      const displayMapH =
                        draftMapW !== null
                          ? Math.max(150, Math.round(displayMapW / (mapAspect || 1.428)))
                          : curMapH;

                      const baseW = sliderBaseWidth || curMapW;
                      const minW = Math.min(curMapW - 200, Math.max(300, Math.round(baseW * 0.3)));
                      const maxW = Math.max(curMapW + 200, Math.round(baseW * 1.7));

                      return (
                        <div className="space-y-2 p-2.5 bg-slate-950/80 border border-slate-800/80 rounded-lg text-[11px] text-slate-300">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-slate-400 font-semibold">
                              <FileImage size={13} className="text-amber-400" />
                              <span>Tamanho da Imagem do Mapa:</span>
                            </span>
                            {/* Opção de Girar o Mapa e Tokens em 90° */}
                            <button
                              type="button"
                              onClick={() => {
                                onUpdateTacticalState(rotateTacticalState90(tacticalState));
                              }}
                              className="px-2 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded text-[10px] font-bold flex items-center gap-1 transition-all active:scale-95 cursor-pointer"
                              title="Girar o mapa e todas as suas configurações e tokens em 90° no sentido horário"
                            >
                              <RotateCw size={11} />
                              <span>Girar 90° ({tacticalState.mapRotation || 0}°)</span>
                            </button>
                          </div>

                          <div className="flex items-center gap-2">
                            <div className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 flex items-center justify-between">
                              <span className="text-[10px] text-slate-400">Largura:</span>
                              <span className="font-mono text-xs font-bold text-amber-300">
                                {displayMapW}px
                              </span>
                            </div>
                            <span className="text-slate-500 font-bold">×</span>
                            <div className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 flex items-center justify-between">
                              <span className="text-[10px] text-slate-400">Altura:</span>
                              <span className="font-mono text-xs font-bold text-amber-300">
                                {displayMapH}px
                              </span>
                            </div>
                          </div>

                          {/* Slider de Redimensionamento Proporcional */}
                          <div className="pt-1">
                            <input
                              type="range"
                              min={minW}
                              max={maxW}
                              step="20"
                              value={displayMapW}
                              onChange={(e) => scheduleMapWidthUpdate(Number(e.target.value), mapAspect)}
                              onPointerUp={() => flushMapWidthUpdate(mapAspect)}
                              onMouseUp={() => flushMapWidthUpdate(mapAspect)}
                              onTouchEnd={() => flushMapWidthUpdate(mapAspect)}
                              onBlur={() => flushMapWidthUpdate(mapAspect)}
                              className="w-full accent-amber-500"
                            />
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* SEÇÃO 2: CALIBRAÇÃO DA GRADE (GRID) */}
                  <div className="space-y-3 p-3 bg-slate-900/80 border border-slate-800 rounded-xl">
                    <span className="font-bold text-slate-200 flex items-center gap-1.5 text-xs">
                      <Grid size={13} className="text-amber-400" /> Calibração da Grade & Escala Tática
                    </span>

                    {/* Escala da Grade: Tamanho do Hexágono (hexSize) */}
                    {(() => {
                      const curHex = tacticalState.hexSize || 38;
                      const displayHex = draftHexSize !== null ? draftHexSize : curHex;
                      const baseHex = sliderBaseHexSize || curHex;
                      const minHex = Math.min(curHex - 5, Math.max(10, Math.round(baseHex * 0.35)));
                      const maxHex = Math.max(curHex + 5, Math.round(baseHex * 1.65));

                      return (
                        <div className="space-y-1">
                          <div className="flex justify-end text-[11px] text-slate-300 font-semibold">
                            <span className="font-mono text-amber-400 font-bold">
                              {displayHex}px
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateTacticalState({
                                  hexSize: Math.max(10, curHex - 1),
                                })
                              }
                              className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-white rounded font-mono font-bold"
                              title="Diminuir hexágono"
                            >
                              -
                            </button>
                            <input
                              type="range"
                              min={minHex}
                              max={maxHex}
                              value={displayHex}
                              onChange={(e) => scheduleHexSizeUpdate(Number(e.target.value))}
                              onPointerUp={flushHexSizeUpdate}
                              onMouseUp={flushHexSizeUpdate}
                              onTouchEnd={flushHexSizeUpdate}
                              onBlur={flushHexSizeUpdate}
                              className="flex-1 accent-amber-500"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateTacticalState({
                                  hexSize: Math.min(140, curHex + 1),
                                })
                              }
                              className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-white rounded font-mono font-bold"
                              title="Aumentar hexágono"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Contraste da Grade: Clara vs Escura */}
                    <div>
                      <span className="text-[11px] text-slate-400 block mb-1">
                        Contraste da Grade:
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateTacticalState({
                              gridColor: '#cbd5e1',
                              gridOpacity: 0.28,
                            })
                          }
                          className={`px-2 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 border transition-all ${
                            tacticalState.gridColor !== '#0f172a' &&
                            tacticalState.gridColor !== '#000000' &&
                            tacticalState.gridColor !== '#1e293b'
                              ? 'bg-amber-500 text-slate-950 border-amber-500 font-bold'
                              : 'bg-slate-950 text-slate-300 border-slate-800 hover:bg-slate-850'
                          }`}
                        >
                          <Moon size={12} />
                          <span>Grade Clara</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateTacticalState({
                              gridColor: '#0f172a',
                              gridOpacity: 0.65,
                            })
                          }
                          className={`px-2 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 border transition-all ${
                            tacticalState.gridColor === '#0f172a' ||
                            tacticalState.gridColor === '#000000' ||
                            tacticalState.gridColor === '#1e293b'
                              ? 'bg-amber-500 text-slate-950 border-amber-500 font-bold'
                              : 'bg-slate-950 text-slate-300 border-slate-800 hover:bg-slate-850'
                          }`}
                        >
                          <Sun size={12} />
                          <span>Grade Escura</span>
                        </button>
                      </div>
                    </div>

                    {/* Opacidade da Grade */}
                    {(() => {
                      const displayOpacity = draftGridOpacity !== null ? draftGridOpacity : (tacticalState.gridOpacity ?? 0.28);
                      return (
                        <div>
                          <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                            <span>Opacidade das Linhas:</span>
                            <span className="font-mono text-amber-300 font-bold">
                              {Math.round(displayOpacity * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min="0.05"
                            max="0.8"
                            step="0.05"
                            value={displayOpacity}
                            onChange={(e) => scheduleGridOpacityUpdate(Number(e.target.value))}
                            onPointerUp={flushGridOpacityUpdate}
                            onMouseUp={flushGridOpacityUpdate}
                            onTouchEnd={flushGridOpacityUpdate}
                            onBlur={flushGridOpacityUpdate}
                            className="w-full accent-amber-500"
                          />
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        </div>

        {/* Direita: Controles de Zoom (sem restaurar 100%) e Tokens no Tabuleiro */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-0.5 bg-slate-950/80 p-0.5 rounded-lg border border-slate-800">
            <button
              onClick={onZoomOut}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition-colors cursor-pointer"
              title="Reduzir Zoom (-)"
            >
              <ZoomOut size={13} />
            </button>
            <span className="font-mono text-[11px] text-amber-300 font-bold px-1.5">
              {Math.round((typeof zoom === 'number' ? zoom : tacticalState.zoom || 1) * 100)}%
            </span>
            <button
              onClick={onZoomIn}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition-colors cursor-pointer"
              title="Aumentar Zoom (+)"
            >
              <ZoomIn size={13} />
            </button>
          </div>

          {isMaster && !isRoleplayMode && (
            <button
              type="button"
              onClick={onOpenTokensModal}
              className="px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm active:scale-95 cursor-pointer"
              title="Selecionar quais tokens exibir no tabuleiro ou criar tokens instantâneos"
            >
              <Users size={14} className="text-amber-400" />
              <span>Tokens no Tabuleiro</span>
              {typeof tokensCount === 'number' && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  {tokensCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Controles contextuais (exibidos apenas quando Medir ou Ocultar/Mostrar Áreas estiver ativo) */}
      {((!isRoleplayMode && activeTool === 'ruler') || (isMaster && activeTool === 'fog')) && (
        <div className="flex items-center justify-center gap-1.5 pt-1 border-t border-slate-800/60 flex-wrap">
          {/* 1. Medir */}
          {!isRoleplayMode && activeTool === 'ruler' && (
            <div className="flex items-center gap-1.5 flex-wrap justify-center">
              <div className="flex items-center gap-1 bg-slate-950/80 p-0.5 rounded-lg border border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => onSetRulerType?.('line')}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerType === 'line'
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Distância (Seta)"
                >
                  <Ruler size={12} />
                  <span>Distância (Seta)</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSetRulerType?.('blast')}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerType === 'blast'
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Área de Efeito"
                >
                  <CircleDot size={12} />
                  <span>Área de Efeito</span>
                </button>

                {rulerType === 'blast' && (
                  <div className="flex items-center gap-1 pl-1.5 border-l border-slate-800">
                    <span className="text-[10px] text-slate-400 font-mono">Raio:</span>
                    <button
                      type="button"
                      onClick={() => onSetAreaRadius?.(Math.max(1, (areaRadius || 3) - 1))}
                      className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                      title="Diminuir raio"
                    >
                      <Minus size={11} />
                    </button>
                    <span className="font-mono font-bold text-amber-300 text-xs px-0.5">
                      {areaRadius || 3} yd
                    </span>
                    <button
                      type="button"
                      onClick={() => onSetAreaRadius?.((areaRadius || 3) + 1)}
                      className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                      title="Aumentar raio"
                    >
                      <Plus size={11} />
                    </button>
                  </div>
                )}
              </div>

              {/* Visibilidade da Medição: Só para mim (padrão) vs Para todos */}
              <div className="flex items-center gap-0.5 bg-slate-950/80 p-0.5 rounded-lg border border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => onSetRulerVisibility?.('private')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerVisibility === 'private'
                      ? 'bg-purple-600 text-white font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Visível apenas para você (com indicador roxo)"
                >
                  <EyeOff size={12} />
                  <span>Só para mim</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSetRulerVisibility?.('public')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerVisibility === 'public'
                      ? 'bg-emerald-600 text-white font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Visível para todos na mesa"
                >
                  <Eye size={12} />
                  <span>Para todos</span>
                </button>
              </div>

              {/* Duração da Medição: Instantânea (padrão) vs Fixa */}
              <div className="flex items-center gap-0.5 bg-slate-950/80 p-0.5 rounded-lg border border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => onSetRulerDuration?.('instant')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerDuration === 'instant'
                      ? 'bg-sky-600 text-white font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Mede e desaparece ao soltar ou concluir"
                >
                  <span>Instantânea</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSetRulerDuration?.('fixed')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-all cursor-pointer ${
                    rulerDuration === 'fixed'
                      ? 'bg-amber-500 text-slate-950 font-bold shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Permanece marcada no tabuleiro até ser apagada"
                >
                  <span>Fixa</span>
                </button>
              </div>
            </div>
          )}

          {/* 2. Ocultar / Mostrar Áreas (Fog: Retângulo, Círculo e Polígono) */}
          {isMaster && activeTool === 'fog' && (
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
              {/* Badge indicativo do modo ativo */}
              <span className={`flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-bold border ${
                fogBrushMode === 'hide'
                  ? 'bg-rose-950/60 text-rose-400 border-rose-800/60'
                  : 'bg-emerald-950/60 text-emerald-400 border-emerald-800/60'
              }`}>
                {fogBrushMode === 'hide' ? (
                  <>
                    <EyeOff size={13} />
                    <span>Ocultar:</span>
                  </>
                ) : (
                  <>
                    <Eye size={13} />
                    <span>Revelar:</span>
                  </>
                )}
              </span>

              {/* Seletor das 3 formas: Retângulo, Círculo, Polígono */}
              <div className="flex items-center gap-0.5 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                <button
                  type="button"
                  onClick={() => onSetFogShape?.('rect')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                    fogShape === 'rect'
                      ? fogBrushMode === 'hide'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                  title="Retângulo: clique e arraste no mapa"
                >
                  <Square size={12} />
                  <span>Retângulo</span>
                </button>

                <button
                  type="button"
                  onClick={() => onSetFogShape?.('circle')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                    fogShape === 'circle'
                      ? fogBrushMode === 'hide'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                  title="Círculo: defina o raio em jardas e clique no mapa para estampar"
                >
                  <Circle size={12} />
                  <span>Círculo</span>
                </button>

                <button
                  type="button"
                  onClick={() => onSetFogShape?.('polygon')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                    fogShape === 'polygon'
                      ? fogBrushMode === 'hide'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                  title="Polígono: clique no mapa para criar vértices; fecha no 1º ponto ou no botão Fechar Polígono"
                >
                  <Pentagon size={12} />
                  <span>Polígono</span>
                </button>
              </div>

              {/* Controles específicos da forma selecionada */}
              {fogShape === 'circle' && (
                <div className="flex items-center gap-1 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800">
                  <span className="text-[10px] text-slate-400 font-mono">Raio:</span>
                  <button
                    type="button"
                    onClick={() => onSetFogCircleRadius?.(Math.max(1, (fogCircleRadius || 5) - 1))}
                    className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                    title="Diminuir raio"
                  >
                    <Minus size={11} />
                  </button>
                  <span className={`font-mono font-bold text-xs px-1 ${fogBrushMode === 'hide' ? 'text-rose-300' : 'text-emerald-300'}`}>
                    {fogCircleRadius || 5} yd
                  </span>
                  <button
                    type="button"
                    onClick={() => onSetFogCircleRadius?.((fogCircleRadius || 5) + 1)}
                    className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                    title="Aumentar raio"
                  >
                    <Plus size={11} />
                  </button>
                </div>
              )}

              {fogShape === 'polygon' && (
                <div className="flex items-center gap-1">
                  {fogPolyPointsCount > 0 ? (
                    <div className="flex items-center gap-1 bg-slate-950 px-2 py-0.5 rounded-lg border border-slate-800">
                      <span className="font-mono text-[11px] text-amber-300 font-bold">
                        {fogPolyPointsCount} {fogPolyPointsCount === 1 ? 'vértice' : 'vértices'}
                      </span>
                      {fogPolyPointsCount >= 3 && (
                        <button
                          type="button"
                          onClick={onCloseFogPolygon}
                          className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-all ${
                            fogBrushMode === 'hide'
                              ? 'bg-rose-600 hover:bg-rose-500 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          }`}
                          title="Fechar e aplicar polígono (ou clique no 1º ponto / Enter)"
                        >
                          <Check size={11} />
                          <span>Fechar Polígono</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onUndoFogPolyPoint}
                        className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded cursor-pointer"
                        title="Desfazer último ponto"
                      >
                        <RotateCcw size={11} />
                      </button>
                      <button
                        type="button"
                        onClick={onCancelFogPolygon}
                        className="p-1 bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 rounded cursor-pointer"
                        title="Cancelar polígono"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-slate-400 bg-slate-950 px-2 py-1 rounded-lg border border-slate-800">
                      Clique no mapa para ligar os pontos
                    </span>
                  )}
                </div>
              )}

              {/* Ações rápidas da máscara única (com confirmação) */}
              <div className="flex items-center gap-1 ml-1 pl-1.5 border-l border-slate-800">
                <button
                  type="button"
                  onClick={() => setFogConfirmAction('reveal-all')}
                  className="px-2 py-1 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-300 border border-emerald-800/50 rounded text-xs font-semibold transition-all flex items-center gap-1 cursor-pointer"
                  title="Revelar o mapa inteiro para os jogadores"
                >
                  <Eye size={12} />
                  <span>Revelar tudo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFogConfirmAction('hide-all')}
                  className="px-2 py-1 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 border border-rose-800/50 rounded text-xs font-semibold transition-all flex items-center gap-1 cursor-pointer"
                  title="Ocultar o mapa inteiro com névoa de guerra"
                >
                  <EyeOff size={12} />
                  <span>Ocultar tudo</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>

    <ConfirmModal
      isOpen={fogConfirmAction !== null}
      title={fogConfirmAction === 'hide-all' ? 'Ocultar todo o tabuleiro?' : 'Revelar todo o tabuleiro?'}
      message={
        fogConfirmAction === 'hide-all'
          ? 'Todo o mapa será coberto pela névoa de guerra e as revelações atuais serão descartadas. Deseja continuar?'
          : 'Toda a névoa de guerra será removida e o mapa ficará completamente visível para os jogadores. Deseja continuar?'
      }
      confirmText={fogConfirmAction === 'hide-all' ? 'Ocultar tudo' : 'Revelar tudo'}
      cancelText="Cancelar"
      isDanger={fogConfirmAction === 'hide-all'}
      onConfirm={() => {
        if (fogConfirmAction === 'hide-all') {
          onHideAllFog?.();
        } else if (fogConfirmAction === 'reveal-all') {
          onRevealAllFog?.();
        }
        setFogConfirmAction(null);
      }}
      onCancel={() => setFogConfirmAction(null)}
    />

    <ConfirmModal
      isOpen={sceneToDelete !== null}
      title="Excluir imagem do Roleplay?"
      message={
        sceneToDelete
          ? `A imagem "${sceneToDelete.name}" e todos os seus pins, áreas ocultas e lembretes serão removidos permanentemente. Deseja continuar?`
          : ''
      }
      confirmText="Excluir imagem"
      cancelText="Cancelar"
      isDanger={true}
      onConfirm={handleConfirmDeleteScene}
      onCancel={() => setSceneToDelete(null)}
    />

    </div>
  );
});

TacticalToolbar.displayName = 'TacticalToolbar';
