import { create } from "zustand";

import { api } from "@/lib/tauri";
import type {
  CreateProjectInput,
  PaperSortBy,
  ProjectDetailDto,
  ProjectPaperDetailDto,
  ProjectPaperItemDto,
  ProjectSummaryDto,
  PubMedDownloadProgressEvent,
  UpdateProjectInput,
} from "@/types/ipc";

interface ProjectStoreState {
  projects: ProjectSummaryDto[];
  projectsLoading: boolean;
  activeProjectId: string | null;
  projectDetail: ProjectDetailDto | null;
  papers: ProjectPaperItemDto[];
  papersLoading: boolean;

  searchText: string;
  sourceFilter: string;
  sortBy: PaperSortBy;

  selectedPaperId: string | null;
  selectedPaperDetail: ProjectPaperDetailDto | null;
  paperDetailLoading: boolean;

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

  setSearchText: (text: string) => void;
  setSourceFilter: (source: string) => void;
  setSortBy: (sortBy: PaperSortBy) => void;
  fetchPapersForActiveProject: () => Promise<void>;

  selectPaper: (paperId: string | null) => Promise<void>;
  removePapersFromActiveProject: (paperIds: string[]) => Promise<number>;

  setDownloadProgress: (event: PubMedDownloadProgressEvent | null) => void;
}

export const useProjectStore = create<ProjectStoreState>((set, get) => ({
  projects: [],
  projectsLoading: false,
  activeProjectId: null,
  projectDetail: null,
  papers: [],
  papersLoading: false,

  searchText: "",
  sourceFilter: "all",
  sortBy: "imported_desc",

  selectedPaperId: null,
  selectedPaperDetail: null,
  paperDetailLoading: false,

  downloadProgress: null,

  loadProjects: async () => {
    set({ projectsLoading: true });
    try {
      const projects = await api.listProjects();
      const currentActive = get().activeProjectId;
      const nextActive =
        currentActive && projects.some((p) => p.id === currentActive)
          ? currentActive
          : projects[0]?.id ?? null;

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
          selectedPaperId: null,
          selectedPaperDetail: null,
        });
      }
      return projects;
    } catch (err) {
      set({ projectsLoading: false });
      throw err;
    }
  },

  selectProject: async (projectId) => {
    set({
      activeProjectId: projectId,
      selectedPaperId: null,
      selectedPaperDetail: null,
      searchText: "",
      sourceFilter: "all",
    });
    if (!projectId) {
      set({ projectDetail: null, papers: [] });
      return;
    }
    await get().refreshActiveProject();
  },

  refreshActiveProject: async () => {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    set({ papersLoading: true });
    try {
      const { searchText, sourceFilter, sortBy } = get();
      const [detail, papers] = await Promise.all([
        api.getProjectDetail(projectId),
        api.listProjectPapers(projectId, {
          search: searchText || undefined,
          sourceType: sourceFilter === "all" ? undefined : sourceFilter,
          sortBy,
        }),
      ]);
      set((s) => ({
        projectDetail: detail,
        papers,
        papersLoading: false,
        projects: s.projects.map((p) =>
          p.id === detail.project.id ? detail.project : p,
        ),
      }));
    } catch (err) {
      set({ papersLoading: false });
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
      searchText: "",
      sourceFilter: "all",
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
    });
    await get().refreshActiveProject();
    return cloned;
  },

  deleteProject: async (projectId) => {
    await api.deleteProject(projectId);
    const projects = await api.listProjects();
    const wasActive = get().activeProjectId === projectId;
    const nextActive = wasActive
      ? projects[0]?.id ?? null
      : get().activeProjectId;
    set({
      projects,
      activeProjectId: nextActive,
      selectedPaperId: wasActive ? null : get().selectedPaperId,
      selectedPaperDetail: wasActive ? null : get().selectedPaperDetail,
    });
    if (nextActive) {
      await get().refreshActiveProject();
    } else {
      set({ projectDetail: null, papers: [] });
    }
  },

  setSearchText: (searchText) => set({ searchText }),
  setSourceFilter: (sourceFilter) => set({ sourceFilter }),
  setSortBy: (sortBy) => set({ sortBy }),

  fetchPapersForActiveProject: async () => {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    set({ papersLoading: true });
    try {
      const { searchText, sourceFilter, sortBy } = get();
      const papers = await api.listProjectPapers(projectId, {
        search: searchText || undefined,
        sourceType: sourceFilter === "all" ? undefined : sourceFilter,
        sortBy,
      });
      set({ papers, papersLoading: false });
    } catch (err) {
      set({ papersLoading: false });
      throw err;
    }
  },

  selectPaper: async (paperId) => {
    const projectId = get().activeProjectId;
    if (!paperId || !projectId) {
      set({ selectedPaperId: null, selectedPaperDetail: null });
      return;
    }
    set({ selectedPaperId: paperId, paperDetailLoading: true });
    try {
      const detail = await api.getProjectPaperDetail(projectId, paperId);
      set({ selectedPaperDetail: detail, paperDetailLoading: false });
    } catch (err) {
      set({ paperDetailLoading: false });
      throw err;
    }
  },

  removePapersFromActiveProject: async (paperIds) => {
    const projectId = get().activeProjectId;
    if (!projectId || paperIds.length === 0) return 0;
    const removed = await api.removeProjectPapers(projectId, paperIds);
    const selected = get().selectedPaperId;
    if (selected && paperIds.includes(selected)) {
      set({ selectedPaperId: null, selectedPaperDetail: null });
    }
    await get().refreshActiveProject();
    return removed;
  },

  setDownloadProgress: (downloadProgress) => set({ downloadProgress }),
}));
