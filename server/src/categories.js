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

export const CATEGORY_MAP = new Map(CATEGORIES.map((category) => [category.id, category]));
export const CATEGORY_NAME_MAP = new Map(CATEGORIES.map((category) => [category.name, category.id]));

export const CATEGORY_KEYWORDS = {
  food: ['早饭', '午餐', '午饭', '晚餐', '晚饭', '早餐', '吃', '饭', '咖啡', '奶茶', '外卖', '面', '餐', '火锅', '零食'],
  transport: ['打车', '滴滴', '出租', '公交', '地铁', '高铁', '火车', '加油', '油费', '车费', '机票'],
  shopping: ['购物', '买', '衣服', '鞋', '超市', '淘宝', '京东', '日用品', '化妆品'],
  entertainment: ['电影', '游戏', 'KTV', '唱歌', '演出', '门票', '剧本杀', '健身'],
  housing: ['房租', '水电', '电费', '水费', '物业', '燃气', '宽带', '家具'],
  health: ['药', '医院', '挂号', '体检', '看病', '门诊', '牙'],
  education: ['买书', '书', '课程', '学费', '培训', '考试', '文具', '网课'],
  other: []
};


export const CATEGORY_IDS = new Set(CATEGORY_MAP.keys());
