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

interface ProjectStoreState {
  projects: ProjectSummaryDto[];
  projectsLoading: boolean;
  activeProjectId: string | null;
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

  downloadProgress: PubMedDownloadProgressEvent | null;

  loadProjects: () => Promise<ProjectSummaryDto[]>;
  selectProject: (projectId: string | null) => Promise<void>;
  refreshActiveProject: () => Promise<void>;
  createProject: (input: CreateProjectInput) => Promise<ProjectSummaryDto>;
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

  setDownloadProgress: (event: PubMedDownloadProgressEvent | null) => void;
}

let projectLoadSeq = 0;
let papersLoadSeq = 0;
let paperDetailSeq = 0;

export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  projects: [],
  projectsLoading: false,
  activeProjectId: null,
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

  downloadProgress: null,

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

  selectProject: async (projectId) => {
    projectLoadSeq += 1;
    papersLoadSeq += 1;
    paperDetailSeq += 1;
    set({
      activeProjectId: projectId,
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      selectedPaperIds: [],
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
    });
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
      // P1-6: Discard stale async responses if user switched projects while in flight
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

  createProject: async (input) => {
    const created = await api.createProject(input);
    const projects = await api.listProjects();
    set({
      projects,
      activeProjectId: created.id,
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      selectedPaperIds: [],
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
    });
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
    set({
      projects,
      activeProjectId: nextActive,
      selectedPaperId: wasActive ? null : get().selectedPaperId,
      selectedPaperDetail: wasActive ? null : get().selectedPaperDetail,
      selectedPaperAnalysis: wasActive ? null : get().selectedPaperAnalysis,
      selectedPaperIds: wasActive ? [] : get().selectedPaperIds,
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
              analysisStatus: "succeeded",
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
    }
  },

  loadBatchRuntimeStatus: async (projectId) => {
    const pid = projectId ?? get().activeProjectId;
    if (!pid) return;
    const snap = await api.getBatchRuntimeStatus(pid);
    if (get().activeProjectId === pid) {
      set({ batchSnapshot: snap });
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
              analyzedCount: snapshot.succeededCount + snapshot.cachedCount,
              reusedCacheCount: snapshot.cachedCount,
            }
          : p,
      );
      if (s.activeProjectId !== snapshot.projectId) {
        return { projects: nextProjects };
      }
      const existingLogs = s.batchSnapshot?.logs ?? [];
      return {
        projects: nextProjects,
        batchSnapshot: {
          ...snapshot,
          logs: snapshot.logs.length > 0 ? snapshot.logs : existingLogs,
        },
      };
    });
  },

  appendBatchLog: (projectId, entry) => {
    set((s) => {
      if (s.activeProjectId !== projectId || !s.batchSnapshot) return {};
      const nextLogs = [...s.batchSnapshot.logs.slice(-199), entry];
      return {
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

  setDownloadProgress: (downloadProgress) => set({ downloadProgress }),
}));
