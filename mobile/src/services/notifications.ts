import * as Notifications from "expo-notifications";
import { ConversationSegment, DailyReport } from "../types";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function requestNotificationPermission(): Promise<boolean> {
  const { status: existing } = await Notifications.getPermissionsAsync();
  if (existing === "granted") return true;
  const { status } = await Notifications.requestPermissionsAsync();
  return status === "granted";
}

/**
 * Triggers an iOS local notification immediately.
 * Works with free Apple ID sideloading (no paid APNs push certificate required).
 */
export async function notifySegmentAnalyzed(
  segment: ConversationSegment
): Promise<void> {
  const todoCount = segment.todos.length;
  const title =
    todoCount > 0
      ? `EchoDaily · 提取到 ${todoCount} 条新待办`
      : `EchoDaily · 新对话纪要 (${segment.mood_label})`;

  const body =
    todoCount > 0
      ? `${segment.todos[0].title}${todoCount > 1 ? ` 等 ${todoCount} 项` : ""}`
      : segment.summary;

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      sound: true,
    },
    trigger: null,
  });
}

export async function notifyDailyReportUpdated(
  report: DailyReport
): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `EchoDaily · 定时内容复盘已更新（共 ${report.segment_count} 段）`,
      body: report.executive_summary,
      sound: true,
    },
    trigger: null,
  });
}

export async function notifyRecordingInterrupted(reason?: string): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: "EchoDaily · 录音已中断",
      body: reason
        ? `系统中断了后台录音（${reason.slice(0, 40)}），点此立即续录。`
        : "点此打开 EchoDaily 自动保存已录内容并继续录制。",
      sound: true,
    },
    trigger: null,
  });
}
