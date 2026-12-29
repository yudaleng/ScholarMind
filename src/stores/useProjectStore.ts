import { create } from "zustand";

import {
  DEFAULT_REVIEW_FILTER,
  normalizeReviewFilterForIpc,
} from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import type {
  AnalysisDetailDto,
  BatchLogEntry,
  BatchProgressSnapshot,
  CreateProjectInput,
  JournalMetricsDto,
  ProjectDetailDto,
  ProjectPaperDetailDto,
  ProjectPaperFilter,
  ProjectSummaryDto,
  PubMedDownloadProgressEvent,
  ReviewPaperRowDto,
  ScreeningStatus,
  ScreeningUpdateResult,
  UpdateProjectInput,
} from "@/types/ipc";

export type ProjectStep = "ingest" | "analyze" | "review" | "export";
export type IngestSubTab = "pubmed" | "local";

function isDownloadTerminal(status: string): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

function resolveDefaultProjectStep(project: ProjectSummaryDto): ProjectStep {
  if (project.paperCount === 0) {
    return "ingest";
  }
  if (project.analyzedCount > 0) {
    return "review";
  }
  return "analyze";
}

interface ProjectStoreState {
  projects: ProjectSummaryDto[];
  projectsLoading: boolean;
  activeProjectId: string | null;
  activeProjectStep: ProjectStep;
  ingestInitialTab: IngestSubTab;
  projectDetail: ProjectDetailDto | null;
  papers: ReviewPaperRowDto[];
  papersLoading: boolean;

  reviewFilter: ProjectPaperFilter;
  selectedPaperIds: string[];

  selectedPaperId: string | null;
  selectedPaperDetail: ProjectPaperDetailDto | null;
  selectedPaperAnalysis: AnalysisDetailDto | null;
  paperDetailLoading: boolean;

  journalMetrics: Record<string, JournalMetricsDto>;
  batchSnapshot: BatchProgressSnapshot | null;
  batchSnapshotsByProject: Record<string, BatchProgressSnapshot>;

  /** H5: Global persistent active PubMed download snapshots keyed by projectId */
  activeDownloads: Record<string, PubMedDownloadProgressEvent>;
  /** Legacy compatibility accessor pointing to the active project's download event */
  downloadProgress: PubMedDownloadProgressEvent | null;

  setProjectStep: (step: ProjectStep, ingestTab?: IngestSubTab) => void;
  setIngestInitialTab: (tab: IngestSubTab) => void;

  loadProjects: () => Promise<ProjectSummaryDto[]>;
  selectProject: (
    projectId: string | null,
    options?: { step?: ProjectStep; ingestTab?: IngestSubTab },
  ) => Promise<void>;
  refreshActiveProject: () => Promise<void>;
  createProject: (
    input: CreateProjectInput,
    options?: { step?: ProjectStep; ingestTab?: IngestSubTab },
  ) => Promise<ProjectSummaryDto>;
  updateProject: (
    projectId: string,
    input: UpdateProjectInput,
  ) => Promise<ProjectSummaryDto>;
  cloneProjectConfig: (
    projectId: string,
    newName?: string,
  ) => Promise<ProjectSummaryDto>;
  deleteProject: (projectId: string) => Promise<void>;

  setReviewFilter: (patch: Partial<ProjectPaperFilter>) => void;
  resetReviewFilter: () => void;
  fetchPapersForActiveProject: () => Promise<void>;

  togglePaperSelection: (paperId: string) => void;
  setSelectedPaperIds: (paperIds: string[]) => void;
  clearPaperSelection: () => void;

  selectPaper: (paperId: string | null) => Promise<void>;
  updateScreening: (
    paperIds: string[],
    screeningStatus: ScreeningStatus,
    screeningNote?: string,
  ) => Promise<ScreeningUpdateResult | null>;
  savePaperEdits: (
    paperId: string,
    editedJson?: Record<string, unknown> | null,
    editedTitleZh?: string | null,
    editedAbstractZh?: string | null,
  ) => Promise<AnalysisDetailDto | null>;
  resetPaperEdits: (paperId: string) => Promise<AnalysisDetailDto | null>;
  removePapersFromActiveProject: (paperIds: string[]) => Promise<number>;

  refreshJournalMetrics: (projectId?: string) => Promise<void>;
  loadBatchRuntimeStatus: (projectId?: string) => Promise<void>;
  applyBatchSnapshot: (snapshot: BatchProgressSnapshot) => void;
  appendBatchLog: (projectId: string, entry: BatchLogEntry) => void;

  loadActiveDownloads: () => Promise<PubMedDownloadProgressEvent[]>;
  setDownloadProgress: (event: PubMedDownloadProgressEvent | null) => void;
  clearDownloadProgress: (projectId: string) => void;
}

let projectLoadSeq = 0;
let papersLoadSeq = 0;
let paperDetailSeq = 0;

export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  projects: [],
  projectsLoading: false,
  activeProjectId: null,
  activeProjectStep: "review",
  ingestInitialTab: "pubmed",
  projectDetail: null,
  papers: [],
  papersLoading: false,

  reviewFilter: { ...DEFAULT_REVIEW_FILTER },
  selectedPaperIds: [],

  selectedPaperId: null,
  selectedPaperDetail: null,
  selectedPaperAnalysis: null,
  paperDetailLoading: false,

  journalMetrics: {},
  batchSnapshot: null,
  batchSnapshotsByProject: {},

  activeDownloads: {},
  downloadProgress: null,

  setProjectStep: (step, ingestTab) =>
    set((s) => ({
      activeProjectStep: step,
      ingestInitialTab: ingestTab ?? s.ingestInitialTab,
    })),

  setIngestInitialTab: (ingestInitialTab) => set({ ingestInitialTab }),

  loadProjects: async () => {
    set({ projectsLoading: true });
    try {
      const projects = await api.listProjects();
      const currentActive = get().activeProjectId;
      const nextActive =
        currentActive && projects.some((p) => p.id === currentActive)
          ? currentActive
          : (projects[0]?.id ?? null);

      set({
        projects,
        projectsLoading: false,
        activeProjectId: nextActive,
      });

      if (nextActive) {
        await get().refreshActiveProject();
      } else {
        set({
          projectDetail: null,
          papers: [],
          journalMetrics: {},
          batchSnapshot: null,
          downloadProgress: null,
          reviewFilter: { ...DEFAULT_REVIEW_FILTER },
          selectedPaperIds: [],
          selectedPaperId: null,
          selectedPaperDetail: null,
          selectedPaperAnalysis: null,
        });
      }
      return projects;
    } catch (err) {
      set({ projectsLoading: false });
      throw err;
    }
  },

  selectProject: async (projectId, options) => {
    projectLoadSeq += 1;
    papersLoadSeq += 1;
    paperDetailSeq += 1;
    const existing = projectId
      ? get().projects.find((p) => p.id === projectId)
      : null;
    const nextStep =
      options?.step ??
      (existing ? resolveDefaultProjectStep(existing) : "ingest");

    set((s) => ({
      activeProjectId: projectId,
      activeProjectStep: nextStep,
      ingestInitialTab: options?.ingestTab ?? s.ingestInitialTab,
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      selectedPaperIds: [],
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
      downloadProgress: projectId ? (s.activeDownloads[projectId] ?? null) : null,
    }));
    if (!projectId) {
      set({
        projectDetail: null,
        papers: [],
        journalMetrics: {},
        batchSnapshot: null,
        downloadProgress: null,
      });
      return;
    }
    await get().refreshActiveProject();
    if (!options?.step) {
      const detail = get().projectDetail;
      if (detail && detail.project.id === projectId) {
        set({ activeProjectStep: resolveDefaultProjectStep(detail.project) });
      }
    }
  },

  refreshActiveProject: async () => {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    const reqSeq = ++projectLoadSeq;
    const papersSeq = ++papersLoadSeq;
    set({ papersLoading: true });
    try {
      const filter = normalizeReviewFilterForIpc(get().reviewFilter);
      const [detail, papers, journalMetrics, batchSnapshot] = await Promise.all([
        api.getProjectDetail(projectId),
        api.listReviewPapers(projectId, filter),
        api.getProjectJournalMetrics(projectId).catch(() => ({})),
        api.getBatchRuntimeStatus(projectId).catch(() => null),
      ]);
      // Discard stale async responses if user switched projects while in flight
      if (
        reqSeq !== projectLoadSeq ||
        papersSeq !== papersLoadSeq ||
        get().activeProjectId !== projectId
      ) {
        return;
      }
      const validIds = new Set(papers.map((p) => p.paperId));
      set((s) => ({
        projectDetail: detail,
        papers,
        selectedPaperIds: s.selectedPaperIds.filter((id) => validIds.has(id)),
        journalMetrics,
        batchSnapshot,
        batchSnapshotsByProject: batchSnapshot
          ? {
              ...s.batchSnapshotsByProject,
              [projectId]: batchSnapshot,
            }
          : s.batchSnapshotsByProject,
        downloadProgress: s.activeDownloads[projectId] ?? null,
        papersLoading: false,
        projects: s.projects.map((p) =>
          p.id === detail.project.id ? detail.project : p,
        ),
      }));
    } catch (err) {
      if (reqSeq === projectLoadSeq) {
        set({ papersLoading: false });
      }
      throw err;
    }
  },

  createProject: async (input, options) => {
    const created = await api.createProject(input);
    const projects = await api.listProjects();
    set((s) => ({
      projects,
      activeProjectId: created.id,
      activeProjectStep: options?.step ?? "ingest",
      ingestInitialTab: options?.ingestTab ?? s.ingestInitialTab,
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      selectedPaperIds: [],
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
      downloadProgress: s.activeDownloads[created.id] ?? null,
    }));
    await get().refreshActiveProject();
    return created;
  },

  updateProject: async (projectId, input) => {
    const updated = await api.updateProject(projectId, input);
    const projects = await api.listProjects();
    set({ projects });
    if (get().activeProjectId === projectId) {
      await get().refreshActiveProject();
    }
    return updated;
  },

  cloneProjectConfig: async (projectId, newName) => {
    const cloned = await api.cloneProjectConfig(projectId, newName);
    const projects = await api.listProjects();
    set({
      projects,
      activeProjectId: cloned.id,
      activeProjectStep: "ingest",
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      selectedPaperIds: [],
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
    });
    await get().refreshActiveProject();
    return cloned;
  },

  deleteProject: async (projectId) => {
    await api.deleteProject(projectId);
    const projects = await api.listProjects();
    const wasActive = get().activeProjectId === projectId;
    const nextActive = wasActive
      ? (projects[0]?.id ?? null)
      : get().activeProjectId;
    set((s) => {
      const nextDownloads = { ...s.activeDownloads };
      delete nextDownloads[projectId];
      const nextSnapshots = { ...s.batchSnapshotsByProject };
      delete nextSnapshots[projectId];
      return {
        projects,
        activeProjectId: nextActive,
        activeDownloads: nextDownloads,
        batchSnapshotsByProject: nextSnapshots,
        selectedPaperId: wasActive ? null : s.selectedPaperId,
        selectedPaperDetail: wasActive ? null : s.selectedPaperDetail,
        selectedPaperAnalysis: wasActive ? null : s.selectedPaperAnalysis,
        selectedPaperIds: wasActive ? [] : s.selectedPaperIds,
      };
    });
    if (nextActive) {
      await get().refreshActiveProject();
    } else {
      projectLoadSeq += 1;
      papersLoadSeq += 1;
      paperDetailSeq += 1;
      set({
        projectDetail: null,
        papers: [],
        journalMetrics: {},
        batchSnapshot: null,
        downloadProgress: null,
        reviewFilter: { ...DEFAULT_REVIEW_FILTER },
      });
    }
  },

  setReviewFilter: (patch) =>
    set((s) => ({
      reviewFilter: {
        ...s.reviewFilter,
        ...patch,
      },
    })),

  resetReviewFilter: () =>
    set({
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
    }),

  fetchPapersForActiveProject: async () => {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    const reqSeq = ++papersLoadSeq;
    set({ papersLoading: true });
    try {
      const filter = normalizeReviewFilterForIpc(get().reviewFilter);
      const papers = await api.listReviewPapers(projectId, filter);
      if (reqSeq !== papersLoadSeq || get().activeProjectId !== projectId) {
        return;
      }
      const validIds = new Set(papers.map((p) => p.paperId));
      set((s) => ({
        papers,
        selectedPaperIds: s.selectedPaperIds.filter((id) => validIds.has(id)),
        papersLoading: false,
      }));
    } catch (err) {
      if (reqSeq === papersLoadSeq) {
        set({ papersLoading: false });
      }
      throw err;
    }
  },

  togglePaperSelection: (paperId) =>
    set((s) => {
      const exists = s.selectedPaperIds.includes(paperId);
      return {
        selectedPaperIds: exists
          ? s.selectedPaperIds.filter((id) => id !== paperId)
          : [...s.selectedPaperIds, paperId],
      };
    }),

  setSelectedPaperIds: (selectedPaperIds) => set({ selectedPaperIds }),

  clearPaperSelection: () => set({ selectedPaperIds: [] }),

  selectPaper: async (paperId) => {
    const projectId = get().activeProjectId;
    const reqSeq = ++paperDetailSeq;
    if (!paperId || !projectId) {
      set({
        selectedPaperId: null,
        selectedPaperDetail: null,
        selectedPaperAnalysis: null,
        paperDetailLoading: false,
      });
      return;
    }
    set({ selectedPaperId: paperId, paperDetailLoading: true });
    try {
      const [detail, analysis] = await Promise.all([
        api.getProjectPaperDetail(projectId, paperId),
        api.getPaperAnalysisDetail(projectId, paperId).catch(() => null),
      ]);
      if (
        reqSeq !== paperDetailSeq ||
        get().activeProjectId !== projectId ||
        get().selectedPaperId !== paperId
      ) {
        return;
      }
      set({
        selectedPaperDetail: detail,
        selectedPaperAnalysis: analysis,
        paperDetailLoading: false,
      });
    } catch (err) {
      if (reqSeq === paperDetailSeq) {
        set({ paperDetailLoading: false });
      }
      throw err;
    }
  },

  updateScreening: async (paperIds, screeningStatus, screeningNote) => {
    const projectId = get().activeProjectId;
    if (!projectId || paperIds.length === 0) return null;

    // Capture current order before re-fetch so we can retain adjacent focus if filtered out (M5)
    const prevPapers = get().papers;
    const prevSelectedId = get().selectedPaperId;
    const prevSelectedIdx = prevSelectedId
      ? prevPapers.findIndex((p) => p.paperId === prevSelectedId)
      : -1;
    const hadDetailOpen = Boolean(get().selectedPaperDetail);

    const result = await api.updatePaperScreening({
      projectId,
      paperIds,
      screeningStatus,
      screeningNote,
    });

    const idSet = new Set(paperIds);
    const hasActiveScreeningFilter =
      (get().reviewFilter.screeningStatuses?.length ?? 0) > 0;

    set((s) => {
      const updatedProject = s.projectDetail
        ? {
            ...s.projectDetail,
            project: {
              ...s.projectDetail.project,
              includeCount: result.includeCount,
              excludeCount: result.excludeCount,
              maybeCount: result.maybeCount,
              unreviewedCount: result.unreviewedCount,
            },
          }
        : null;

      return {
        projectDetail: updatedProject,
        projects: s.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                includeCount: result.includeCount,
                excludeCount: result.excludeCount,
                maybeCount: result.maybeCount,
                unreviewedCount: result.unreviewedCount,
              }
            : p,
        ),
        papers: s.papers.map((row) =>
          idSet.has(row.paperId)
            ? {
                ...row,
                screeningStatus,
                screeningNote:
                  screeningNote !== undefined ? screeningNote : row.screeningNote,
              }
            : row,
        ),
        selectedPaperDetail:
          s.selectedPaperDetail && idSet.has(s.selectedPaperDetail.paperId)
            ? {
                ...s.selectedPaperDetail,
                screeningStatus,
                screeningNote:
                  screeningNote !== undefined
                    ? screeningNote
                    : s.selectedPaperDetail.screeningNote,
              }
            : s.selectedPaperDetail,
      };
    });

    if (hasActiveScreeningFilter) {
      await get().fetchPapersForActiveProject();
      const nextPapers = get().papers;
      if (
        prevSelectedId &&
        prevSelectedIdx >= 0 &&
        !nextPapers.some((p) => p.paperId === prevSelectedId)
      ) {
        const nextIndex = Math.min(prevSelectedIdx, nextPapers.length - 1);
        const adjacentId =
          nextIndex >= 0 ? (nextPapers[nextIndex]?.paperId ?? null) : null;
        if (hadDetailOpen && adjacentId) {
          await get().selectPaper(adjacentId);
        } else {
          set({
            selectedPaperId: adjacentId,
            selectedPaperDetail: adjacentId ? get().selectedPaperDetail : null,
            selectedPaperAnalysis: adjacentId ? get().selectedPaperAnalysis : null,
          });
        }
      }
    }

    return result;
  },

  savePaperEdits: async (
    paperId,
    editedJson,
    editedTitleZh,
    editedAbstractZh,
  ) => {
    const projectId = get().activeProjectId;
    if (!projectId) return null;
    const saved = await api.savePaperAnalysisEdits(
      projectId,
      paperId,
      editedJson,
      editedTitleZh,
      editedAbstractZh,
    );

    const nextEffective: Record<string, string> = {};
    const mergedObj = {
      ...(saved.structuredJson ?? {}),
      ...(saved.editedJson ?? {}),
    };
    for (const [k, v] of Object.entries(mergedObj)) {
      if (v === null || v === undefined) continue;
      nextEffective[k] = Array.isArray(v) ? v.join("；") : String(v);
    }

    const hasEditedFields = Boolean(
      saved.editedJson && Object.keys(saved.editedJson).length > 0,
    );
    const hasEditedTranslation = Boolean(
      saved.editedTitleZh || saved.editedAbstractZh,
    );

    set((s) => ({
      selectedPaperAnalysis:
        s.selectedPaperId === paperId ? saved : s.selectedPaperAnalysis,
      selectedPaperDetail:
        s.selectedPaperDetail && s.selectedPaperDetail.paperId === paperId
          ? {
              ...s.selectedPaperDetail,
              reusedFromCache: false,
            }
          : s.selectedPaperDetail,
      papers: s.papers.map((row) =>
        row.paperId === paperId
          ? {
              ...row,
              reusedFromCache: false,
              activeAnalysisId: saved.id,
              analysisStatus: saved.status || "succeeded",
              isEdited: hasEditedFields || hasEditedTranslation,
              effectiveFields: nextEffective,
              titleZh: saved.titleZh ?? null,
              abstractZh: saved.abstractZh ?? null,
              aiTitleZh: saved.aiTitleZh ?? null,
              aiAbstractZh: saved.aiAbstractZh ?? null,
              editedTitleZh: saved.editedTitleZh ?? null,
              editedAbstractZh: saved.editedAbstractZh ?? null,
            }
          : row,
      ),
    }));

    return saved;
  },

  resetPaperEdits: async (paperId) => {
    const projectId = get().activeProjectId;
    if (!projectId) return null;
    const restored = await api.resetPaperAnalysisEdits(projectId, paperId);

    const nextEffective: Record<string, string> = {};
    if (restored?.structuredJson) {
      for (const [k, v] of Object.entries(restored.structuredJson)) {
        if (v === null || v === undefined) continue;
        nextEffective[k] = Array.isArray(v) ? v.join("；") : String(v);
      }
    }

    set((s) => ({
      selectedPaperAnalysis:
        s.selectedPaperId === paperId ? restored : s.selectedPaperAnalysis,
      papers: s.papers.map((row) =>
        row.paperId === paperId
          ? {
              ...row,
              activeAnalysisId: restored ? restored.id : null,
              analysisStatus: restored ? restored.status : "pending",
              isEdited: false,
              effectiveFields: nextEffective,
              titleZh: restored?.titleZh ?? null,
              abstractZh: restored?.abstractZh ?? null,
              aiTitleZh: restored?.aiTitleZh ?? null,
              aiAbstractZh: restored?.aiAbstractZh ?? null,
              editedTitleZh: null,
              editedAbstractZh: null,
            }
          : row,
      ),
    }));

    return restored;
  },

  refreshJournalMetrics: async (projectId) => {
    const pid = projectId ?? get().activeProjectId;
    if (!pid) return;
    const map = await api.getProjectJournalMetrics(pid);
    if (get().activeProjectId === pid) {
      set({ journalMetrics: map });
      // M3: Sync review table rows immediately after journal metrics refresh
      await get().fetchPapersForActiveProject().catch(() => {});
    }
  },

  loadBatchRuntimeStatus: async (projectId) => {
    const pid = projectId ?? get().activeProjectId;
    if (!pid) return;
    const snap = await api.getBatchRuntimeStatus(pid);
    if (get().activeProjectId === pid) {
      set((s) => ({
        batchSnapshot: snap,
        batchSnapshotsByProject: snap
          ? { ...s.batchSnapshotsByProject, [pid]: snap }
          : s.batchSnapshotsByProject,
      }));
    }
  },

  applyBatchSnapshot: (snapshot) => {
    set((s) => {
      const nextProjects = s.projects.map((p) =>
        p.id === snapshot.projectId
          ? {
              ...p,
              status: snapshot.status,
              pauseReason: snapshot.pauseReason,
              analyzedCount:
                (snapshot.projectSucceededTotal ?? 0) > 0
                  ? (snapshot.projectSucceededTotal ?? 0)
                  : snapshot.succeededCount + snapshot.cachedCount,
              reusedCacheCount: snapshot.cachedCount,
              costByCurrency:
                snapshot.costByCurrency &&
                Object.keys(snapshot.costByCurrency).length > 0
                  ? snapshot.costByCurrency
                  : p.costByCurrency,
            }
          : p,
      );
      const existingForProj = s.batchSnapshotsByProject[snapshot.projectId];
      const mergedForProj: BatchProgressSnapshot = {
        ...snapshot,
        logs:
          snapshot.logs.length > 0
            ? snapshot.logs
            : (existingForProj?.logs ?? []),
      };
      const nextSnapshotsByProject = {
        ...s.batchSnapshotsByProject,
        [snapshot.projectId]: mergedForProj,
      };
      if (s.activeProjectId !== snapshot.projectId) {
        return {
          projects: nextProjects,
          batchSnapshotsByProject: nextSnapshotsByProject,
        };
      }
      return {
        projects: nextProjects,
        batchSnapshotsByProject: nextSnapshotsByProject,
        batchSnapshot: mergedForProj,
      };
    });
  },

  appendBatchLog: (projectId, entry) => {
    set((s) => {
      const existing = s.batchSnapshotsByProject[projectId];
      const nextSnapshotsByProject = existing
        ? {
            ...s.batchSnapshotsByProject,
            [projectId]: {
              ...existing,
              logs: [...existing.logs.slice(-199), entry],
            },
          }
        : s.batchSnapshotsByProject;

      if (s.activeProjectId !== projectId || !s.batchSnapshot) {
        return { batchSnapshotsByProject: nextSnapshotsByProject };
      }
      const nextLogs = [...s.batchSnapshot.logs.slice(-199), entry];
      return {
        batchSnapshotsByProject: nextSnapshotsByProject,
        batchSnapshot: {
          ...s.batchSnapshot,
          logs: nextLogs,
        },
      };
    });
  },

  removePapersFromActiveProject: async (paperIds) => {
    const projectId = get().activeProjectId;
    if (!projectId || paperIds.length === 0) return 0;
    const removed = await api.removeProjectPapers(projectId, paperIds);
    const selected = get().selectedPaperId;
    if (selected && paperIds.includes(selected)) {
      set({
        selectedPaperId: null,
        selectedPaperDetail: null,
        selectedPaperAnalysis: null,
      });
    }
    set((s) => ({
      selectedPaperIds: s.selectedPaperIds.filter(
        (id) => !paperIds.includes(id),
      ),
    }));
    await get().refreshActiveProject();
    return removed;
  },

  loadActiveDownloads: async () => {
    const list = await api.listActiveDownloads();
    const map: Record<string, PubMedDownloadProgressEvent> = {};
    for (const item of list) {
      if (!isDownloadTerminal(item.status)) {
        map[item.projectId] = item;
      }
    }
    set((s) => ({
      activeDownloads: map,
      downloadProgress: s.activeProjectId ? (map[s.activeProjectId] ?? null) : null,
    }));
    return list;
  },

  setDownloadProgress: (event) => {
    if (!event) {
      set({ downloadProgress: null });
      return;
    }
    set((s) => {
      const nextDownloads = { ...s.activeDownloads };
      if (isDownloadTerminal(event.status)) {
        delete nextDownloads[event.projectId];
      } else {
        nextDownloads[event.projectId] = event;
      }
      return {
        activeDownloads: nextDownloads,
        downloadProgress:
          s.activeProjectId === event.projectId ? event : s.downloadProgress,
      };
    });
  },

  clearDownloadProgress: (projectId) => {
    set((s) => {
      const nextDownloads = { ...s.activeDownloads };
      delete nextDownloads[projectId];
      return {
        activeDownloads: nextDownloads,
        downloadProgress:
          s.activeProjectId === projectId ? null : s.downloadProgress,
      };
    });
  },
}));
