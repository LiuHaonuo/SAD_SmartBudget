export const CATEGORIES = [
  { id: 'food', name: '餐饮', emoji: '🍜', ratio: 0.30 },
  { id: 'transport', name: '交通', emoji: '🚕', ratio: 0.12 },
  { id: 'shopping', name: '购物', emoji: '🛍️', ratio: 0.15 },
  { id: 'entertainment', name: '娱乐', emoji: '🎮', ratio: 0.09 },
  { id: 'housing', name: '居住', emoji: '🏠', ratio: 0.18 },
  { id: 'health', name: '医疗', emoji: '💊', ratio: 0.06 },
  { id: 'education', name: '教育', emoji: '📚', ratio: 0.05 },
  { id: 'other', name: '其他', emoji: '📦', ratio: 0.05 }
];

export const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

export const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));

// 规则快速通道关键词（对应 SRS 5.4.1 第 2 步的本地预处理）
export const CATEGORY_KEYWORDS = {
  food: ['吃', '饭', '早餐', '午餐', '晚餐', '咖啡', '奶茶', '外卖', '面', '餐', '火锅', '零食'],
  transport: ['打车', '滴滴', '出租', '公交', '地铁', '高铁', '火车', '加油', '油费', '车费', '机票'],
  shopping: ['购物', '买', '衣服', '鞋', '超市', '淘宝', '京东', '日用品', '化妆品'],
  entertainment: ['电影', '游戏', 'KTV', '唱歌', '演出', '门票', '剧本杀', '健身'],
  housing: ['房租', '水电', '电费', '水费', '物业', '燃气', '宽带', '家具'],
  health: ['药', '医院', '挂号', '体检', '看病', '门诊', '牙'],
  education: ['书', '课程', '学费', '培训', '考试', '文具', '网课'],
  other: []
};
