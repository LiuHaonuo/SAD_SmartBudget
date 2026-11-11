export const CATEGORY_META = [
  { id: 'food', name: '餐饮', emoji: '🍜' },
  { id: 'transport', name: '交通', emoji: '🚕' },
  { id: 'shopping', name: '购物', emoji: '🛍️' },
  { id: 'entertainment', name: '娱乐', emoji: '🎮' },
  { id: 'housing', name: '居住', emoji: '🏠' },
  { id: 'health', name: '医疗', emoji: '💊' },
  { id: 'education', name: '教育', emoji: '📚' },
  { id: 'other', name: '其他', emoji: '📦' }
];

export const CATEGORY_NAME = Object.fromEntries(CATEGORY_META.map((c) => [c.id, c.name]));
export const CATEGORY_EMOJI = Object.fromEntries(CATEGORY_META.map((c) => [c.id, c.emoji]));
