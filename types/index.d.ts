export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

export type Snapshot = { context?: number; limits: Limit[] }

export type Place = {
  path: string
  name: string
  branch?: string
  kind: 'worktree' | 'main' | 'folder'
  // 커밋 안 한 파일 수. git 저장소가 아니거나 읽지 못하면 없다
  changes?: number
  // 푸시 안 한 커밋 수. 견줄 원격이 없거나 읽지 못하면 없다
  unpushed?: number
}

declare module 'claude-code' {
  interface PluginState {
    'usage-band': { snapshot: Snapshot | null; alerted: string[]; place: Place | null }
  }
}
