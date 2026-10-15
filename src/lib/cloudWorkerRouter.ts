import { useAppStore } from "../store/appStore";
import { useToastStore } from "../store/toastStore";
import { useCloudTransferStore, dispatchKaggleTransfer, type KaggleTransferRequest } from "./kaggleTransfer";
import { useCloudTranscodeStore, dispatchKaggleTranscode, type KaggleTranscodeRequest } from "./kaggleTranscode";
import { useCloudAlignStore, dispatchKaggleAlign, type KaggleAlignRequest } from "./kaggleAligner";
import { dispatchKaggleRdSeed, type KaggleRdSeedRequest } from "./realDebridSeeder";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

export type CloudWorkerProvider = "kaggle" | "github_actions";
export type ProviderSelection = "auto" | "kaggle" | "github_actions";
export type CloudJobType = "rclone_transfer" | "video_transcode" | "whisper_align" | "dropmb_offload" | "rd_torrent_seed";

async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (typeof window !== "undefined" && (window as any).__TAURI_INTERNALS__) {
    try {
      const res = await tauriFetch(url as any, init as any);
      return res as unknown as Response;
    } catch {
      // Fallback
    }
  }
  return await window.fetch(url, init);
}

/**
 * Counts currently running or queued jobs across all Kaggle pipelines.
 * Retains jobs created < 20 mins ago that have not explicitly completed
 * to prevent transient 404 polling errors from falsely resetting concurrency.
 */
export function getActiveKaggleJobCount(): number {
  const transferJobs = Object.values(useCloudTransferStore.getState().jobs || {});
  const transcodeJobs = Object.values(useCloudTranscodeStore.getState().jobs || {});
  const alignJobs = useCloudAlignStore.getState().jobs || [];

  const now = Date.now();
  const isKaggleActive = (job: { status: string; provider?: string; createdAt?: number; startedAt?: number; completedAt?: number }) => {
    if (job.provider === "github_actions") return false;
    if (job.status === "queued" || job.status === "running") return true;
    const started = job.createdAt || job.startedAt || 0;
    // Keep active if not explicitly completed and was started within the last 20 minutes
    if (job.status !== "complete" && !job.completedAt && started > 0 && now - started < 20 * 60 * 1000) {
      return true;
    }
    return false;
  };

  const activeTransfers = transferJobs.filter(isKaggleActive).length;
  const activeTranscodes = transcodeJobs.filter(isKaggleActive).length;
  const activeAligns = alignJobs.filter(isKaggleActive).length;

  return activeTransfers + activeTranscodes + activeAligns;
}

/**
 * Determines whether a job should route to Kaggle or fall back to GitHub Actions.
 * Supports manual override ("auto" | "kaggle" | "github_actions").
 */
export function pickCloudWorkerProvider(override?: ProviderSelection): {
  provider: CloudWorkerProvider;
  reason: string;
} {
  const { ghaConfig, kaggleUsername, kaggleKey } = useAppStore.getState();
  const activeKaggle = getActiveKaggleJobCount();

  const isKaggleConfigured = Boolean(kaggleUsername?.trim() && kaggleKey?.trim());
  const isGhaConfigured = Boolean(
    ghaConfig?.enabled && ghaConfig?.token?.trim() && ghaConfig?.owner?.trim() && ghaConfig?.repo?.trim()
  );

  if (override === "github_actions") {
    if (!isGhaConfigured) {
      throw new Error("GitHub Actions runner is not fully configured in Settings.");
    }
    return {
      provider: "github_actions",
      reason: "Manually selected GitHub Actions Runner.",
    };
  }

  if (override === "kaggle") {
    if (!isKaggleConfigured) {
      throw new Error("Kaggle credentials are not configured in Settings.");
    }
    return {
      provider: "kaggle",
      reason: "Manually selected Kaggle Cloud Worker.",
    };
  }

  // Auto mode
  if (isKaggleConfigured && activeKaggle < 2) {
    return {
      provider: "kaggle",
      reason: `Kaggle active concurrency (${activeKaggle}/2) allows immediate execution.`,
    };
  }

  if (isGhaConfigured) {
    return {
      provider: "github_actions",
      reason: isKaggleConfigured
        ? `Kaggle concurrency limit reached (${activeKaggle} active jobs). Rotated to GitHub Actions runner.`
        : "Kaggle not configured. Dispatched to GitHub Actions runner.",
    };
  }

  return {
    provider: "kaggle",
    reason: "GitHub Actions fallback not configured; defaulting to Kaggle queue.",
  };
}

/**
 * Validates a GitHub Personal Access Token and repository access.
 */
export async function testGitHubActionsConnection(
  token: string,
  owner: string,
  repo: string
): Promise<{ ok: boolean; message: string; defaultBranch?: string }> {
  try {
    const cleanToken = token.trim();
    const cleanOwner = owner.trim();
    const cleanRepo = repo.trim();

    if (!cleanToken || !cleanOwner || !cleanRepo) {
      return { ok: false, message: "Token, repository owner, and repository name are required." };
    }

    const res = await httpFetch(`https://api.github.com/repos/${cleanOwner}/${cleanRepo}`, {
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });

    if (res.ok) {
      const data = await res.json();
      const defaultBranch = data.default_branch || "main";
      return {
        ok: true,
        message: `Connected to repository ${data.full_name} (default branch: ${defaultBranch}).`,
        defaultBranch,
      };
    }

    if (res.status === 401) {
      return { ok: false, message: "Invalid GitHub Personal Access Token." };
    }
    if (res.status === 404) {
      return { ok: false, message: `Repository ${cleanOwner}/${cleanRepo} not found or token lacks 'repo' scope.` };
    }

    return { ok: false, message: `GitHub API returned HTTP ${res.status}` };
  } catch (err: any) {
    return { ok: false, message: err?.message || "Failed to reach GitHub API." };
  }
}

/**
 * Dispatches a job payload to a GitHub Actions workflow runner.
 */
export async function dispatchGitHubAction(params: {
  jobType: CloudJobType;
  payload: any;
}): Promise<{ runUrl: string; status: string; workflowRunId?: number }> {
  const { ghaConfig } = useAppStore.getState();
  if (!ghaConfig?.token || !ghaConfig?.owner || !ghaConfig?.repo) {
    throw new Error("GitHub Actions runner is not configured in Settings.");
  }

  const { token, owner, repo } = ghaConfig;
  const workflowFile = ghaConfig.workflowFile?.trim() || "cloud_worker.yml";
  const dispatchUrl = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflowFile}/dispatches`;

  const ref = (ghaConfig as any).branch?.trim() || "main";
  const body = {
    ref,
    inputs: {
      job_type: params.jobType,
      payload: typeof params.payload === "string" ? params.payload : JSON.stringify(params.payload),
    },
  };

  const res = await httpFetch(dispatchUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.trim()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok && res.status !== 204) {
    const errorBody = await res.text();
    if (res.status === 404) {
      throw new Error(
        `Failed to dispatch GitHub Action (HTTP 404): Workflow '${workflowFile}' not found in '${owner}/${repo}' on branch '${ref}'. Please verify that '.github/workflows/${workflowFile}' is committed and pushed to your remote repository with 'workflow_dispatch' trigger enabled.`
      );
    }
    throw new Error(`Failed to dispatch GitHub Action (HTTP ${res.status}): ${errorBody}`);
  }

  const runUrl = `https://github.com/${owner}/${repo}/actions`;
  return {
    runUrl,
    status: "queued",
  };
}

// Background poller interval for GitHub Actions workflows
let ghaPollerInterval: any = null;

export function initGitHubActionsPoller() {
  if (ghaPollerInterval) return;

  ghaPollerInterval = setInterval(async () => {
    const { ghaConfig } = useAppStore.getState();
    if (!ghaConfig?.enabled || !ghaConfig?.token || !ghaConfig?.owner || !ghaConfig?.repo) return;

    const transferStore = useCloudTransferStore.getState();
    const transcodeStore = useCloudTranscodeStore.getState();

    const activeTransferGha = Object.values(transferStore.jobs || {}).filter(
      (j) => j.provider === "github_actions" && (j.status === "queued" || j.status === "running")
    );
    const activeTranscodeGha = Object.values(transcodeStore.jobs || {}).filter(
      (j) => j.provider === "github_actions" && (j.status === "queued" || j.status === "running")
    );

    if (activeTransferGha.length === 0 && activeTranscodeGha.length === 0) {
      return;
    }

    try {
      const res = await httpFetch(
        `https://api.github.com/repos/${ghaConfig.owner}/${ghaConfig.repo}/actions/runs?per_page=5`,
        {
          headers: {
            Authorization: `Bearer ${ghaConfig.token.trim()}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
        }
      );

      if (!res.ok) return;
      const data = await res.json();
      const runs: any[] = data?.workflow_runs || [];
      if (runs.length === 0) return;

      const latestRun = runs[0];
      const runStatus = String(latestRun.status || "").toLowerCase();
      const conclusion = String(latestRun.conclusion || "").toLowerCase();
      const runUrl = latestRun.html_url || `https://github.com/${ghaConfig.owner}/${ghaConfig.repo}/actions`;

      // Update transfer jobs
      for (const job of activeTransferGha) {
        if (runStatus === "in_progress" && job.status !== "running") {
          transferStore.updateJob(job.id, { status: "running", kernelUrl: runUrl });
        } else if (runStatus === "completed") {
          const finalStatus = conclusion === "success" ? "complete" : "error";
          transferStore.updateJob(job.id, {
            status: finalStatus,
            kernelUrl: runUrl,
            completedAt: Date.now(),
            failureMessage: conclusion === "success" ? undefined : `GHA runner finished with: ${conclusion}`,
          });

          if (finalStatus === "complete") {
            useToastStore.getState().addToast(`🎉 Cloud ${job.operation.toUpperCase()} completed on GitHub Actions: "${job.title}"!`, "success", 8000);
          } else {
            useToastStore.getState().addToast(`❌ Cloud ${job.operation.toUpperCase()} failed on GitHub Actions for "${job.title}".`, "error", 8000);
          }
        }
      }

      // Update transcode jobs
      for (const job of activeTranscodeGha) {
        if (runStatus === "in_progress" && job.status !== "running") {
          transcodeStore.updateJob(job.id, { status: "running", kernelUrl: runUrl });
        } else if (runStatus === "completed") {
          const finalStatus = conclusion === "success" ? "complete" : "error";
          transcodeStore.updateJob(job.id, {
            status: finalStatus,
            kernelUrl: runUrl,
            completedAt: Date.now(),
            failureMessage: conclusion === "success" ? undefined : `GHA runner finished with: ${conclusion}`,
          });

          if (finalStatus === "complete") {
            useToastStore.getState().addToast(`🎉 Cloud Transcode completed on GitHub Actions: "${job.title}"!`, "success", 8000);
          } else {
            useToastStore.getState().addToast(`❌ Cloud Transcode failed on GitHub Actions for "${job.title}".`, "error", 8000);
          }
        }
      }
    } catch (e) {
      console.warn("Failed polling GitHub Actions workflow runs:", e);
    }
  }, 25000);
}

/**
 * High-level router that automatically executes a cloud operation on Kaggle or GHA.
 */
export async function dispatchCloudTask(params: {
  jobType: CloudJobType;
  payload: any;
  title?: string;
  providerOverride?: ProviderSelection;
}): Promise<{
  provider: CloudWorkerProvider;
  jobId: string;
  url: string;
  kernelSlug?: string;
  status: string;
  reason: string;
}> {
  const { provider, reason } = pickCloudWorkerProvider(params.providerOverride);

  if (provider === "github_actions") {
    const res = await dispatchGitHubAction({
      jobType: params.jobType,
      payload: params.payload,
    });
    const ghaJobId = `gha-${Date.now()}`;
    initGitHubActionsPoller();
    return {
      provider: "github_actions",
      jobId: ghaJobId,
      kernelSlug: ghaJobId,
      url: res.runUrl,
      status: res.status,
      reason,
    };
  }

  // Otherwise route to Kaggle
  switch (params.jobType) {
    case "rclone_transfer": {
      const res = await dispatchKaggleTransfer(params.payload as KaggleTransferRequest);
      return {
        provider: "kaggle",
        jobId: res.job_id,
        kernelSlug: res.kernel_slug,
        url: res.url,
        status: res.status,
        reason,
      };
    }
    case "video_transcode": {
      const res = await dispatchKaggleTranscode(params.payload as KaggleTranscodeRequest);
      return {
        provider: "kaggle",
        jobId: res.job_id,
        kernelSlug: res.kernel_slug,
        url: res.url,
        status: res.status,
        reason,
      };
    }
    case "whisper_align": {
      const res = await dispatchKaggleAlign(params.payload as KaggleAlignRequest);
      return {
        provider: "kaggle",
        jobId: res.job_id,
        kernelSlug: res.kernel_slug,
        url: res.url,
        status: res.status,
        reason,
      };
    }
    case "rd_torrent_seed": {
      const res = await dispatchKaggleRdSeed(params.payload as KaggleRdSeedRequest);
      return {
        provider: "kaggle",
        jobId: res.job_id,
        kernelSlug: res.kernel_slug,
        url: res.url,
        status: res.status,
        reason,
      };
    }
    default:
      throw new Error(`Unsupported job type: ${params.jobType} for Kaggle worker.`);
  }
}

