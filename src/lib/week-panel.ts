export interface PostponedInfo { since: string; count: number; date: string; reason: string; note: string | null; by: string | null }
export interface WeekPdv {
  id: string; name: string; city: string | null; goal: number; done: number; missing: number; late: boolean; in_progress: boolean;
  promoters: { id: string; name: string }[];
  visits: { id: string; date: string; status: string; reason: string | null; promoter_id: string; promoter: string }[];
  postponed: PostponedInfo | null;
}
export interface WeekPanel {
  enabled: boolean; today: string; week_start: string; week_end: string; pdvs: WeekPdv[];
  promoters: { id: string; name: string; stores: number; visits: number; missing: number; postponed: number }[];
}
