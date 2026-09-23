// Generated from src/contract.ts by pnpm build; keep this file in your Client plugin.
import type {} from '@deepseek-ai/cordis';
/** Desktop 更新界面实际需要关注的完整状态。 */
export type AppUpdateSnapshot = {
    readonly kind: 'unavailable';
} | {
    readonly kind: 'none';
} | {
    readonly kind: 'available';
    readonly version: string;
    readonly releaseNotes: string;
} | {
    readonly kind: 'downloading';
    readonly version: string;
    readonly releaseNotes: string;
    readonly downloadedBytes: number;
    readonly totalBytes?: number;
} | {
    readonly kind: 'staged';
    readonly version: string;
    readonly releaseNotes: string;
} | {
    readonly kind: 'failed';
    readonly operation: 'check' | 'download';
    readonly retryable: boolean;
    readonly message: string;
};
/** 接收一次完整 Desktop 更新状态。 */
export type AppUpdateObserver = (snapshot: AppUpdateSnapshot) => void;
/** 向客户端插件提供最小、任务级的 Desktop 更新能力。 */
export interface AppUpdateCapability {
    /** 立即交付当前完整状态，并持续观察严格有序的变化。 */
    observe(observer: AppUpdateObserver): () => void;
    /** 请求打开 Desktop 自有的可信更新界面。 */
    open(): Promise<void>;
}
/** 更新能力调用方可稳定处理的错误类别。 */
export type AppUpdateCapabilityErrorCode = 'unavailable' | 'native_failure';
/** 当前页面可使用的 Desktop 领域能力；单项不可用不影响另一项。 */
export interface DesktopCapabilities {
    readonly apiVersion: 1;
    readonly appUpdate: AppUpdateCapability;
    readonly appIcon: AppIconCapability;
}
/** 当前用户和应用标识共享的图标选择；图片标识不代表磁盘路径。 */
export type AppIconSelection = {
    readonly kind: 'default';
} | {
    readonly kind: 'custom';
    readonly imageId: string;
    readonly previewDataUrl?: string;
};
/** 对单个展示位置执行一次图标操作的结果。 */
export type AppIconTargetResult = {
    readonly kind: 'applied';
} | {
    readonly kind: 'failed';
    readonly code: 'not_writable' | 'native_failure';
    readonly message: string;
};
/** 已保存选择的本次应用结果；两个展示位置可能得到不同结果。 */
export interface AppIconApplyResult {
    readonly selection: AppIconSelection;
    readonly runtime: AppIconTargetResult;
    readonly installed: AppIconTargetResult;
}
/** 第三方插件设置或恢复当前 Desktop 应用图标的任务级 Interface。 */
export interface AppIconCapability {
    /** 导入 File 或 Blob，保存用户选择，并尝试应用运行态与应用文件图标。 */
    setImage(image: Blob): Promise<AppIconApplyResult>;
    /** 保存默认选择，并尝试恢复两个展示位置。 */
    reset(): Promise<AppIconApplyResult>;
}
/** 图标接口可以稳定判断的错误类别。 */
export type AppIconErrorCode = 'unavailable' | 'invalid_image' | 'image_too_large' | 'storage_failed' | 'connection_lost';
/** 图标操作失败的稳定结构，不要求消费者导入错误构造器。 */
export interface AppIconError extends Error {
    readonly code: AppIconErrorCode;
}

declare module '@deepseek-ai/cordis' {
    interface Context { desktop: DesktopCapabilities; }
}
