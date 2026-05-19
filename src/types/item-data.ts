export interface ItemData {
  id: string;
  status: "active" | "pending" | "error" | "complete";
  createdAt: string;
  updatedAt: string;
}
