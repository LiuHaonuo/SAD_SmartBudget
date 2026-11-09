const CATEGORIES = [
    { id: 'food', name: '餐饮', icon: '🍜', defaultRatio: 0.35 },
    { id: 'transport', name: '交通', icon: '🚕', defaultRatio: 0.15 },
    { id: 'shopping', name: '购物', icon: '🛍️', defaultRatio: 0.20 },
    { id: 'entertainment', name: '娱乐', icon: '🎮', defaultRatio: 0.10 },
    { id: 'housing', name: '居住', icon: '🏠', defaultRatio: 0.10 },
    { id: 'health', name: '医疗', icon: '💊', defaultRatio: 0.05 },
    { id: 'education', name: '教育', icon: '📚', defaultRatio: 0.03 },
    { id: 'other', name: '其他', icon: '📦', defaultRatio: 0.02 }
];

const STORAGE_KEY = 'smartbudget_data';

let state = {
    totalBudget: 3000,
    categoryBudgets: [],
    categoryUsed: {}
};

function loadState() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            state = { ...state, ...parsed };
        }
    } catch (e) {
        console.warn('Failed to load state:', e);
    }
    ensureCategoryData();
}

function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function ensureCategoryData() {
    if (!state.categoryBudgets || state.categoryBudgets.length === 0) {
        state.categoryBudgets = CATEGORIES.map(cat => ({
            id: cat.id,
            amount: Math.round(state.totalBudget * cat.defaultRatio)
        }));
        saveState();
    }
    
    if (!state.categoryUsed || Object.keys(state.categoryUsed).length === 0) {
        const usedMap = {};
        const now = new Date();
        const dayOfMonth = now.getDate();
        CATEGORIES.forEach((cat, idx) => {
            const budgetItem = state.categoryBudgets.find(b => b.id === cat.id);
            const catBudget = budgetItem ? budgetItem.amount : 0;
            const progressBase = (0.3 + idx * 0.08);
            const usedAmount = Math.round(catBudget * Math.min(progressBase + dayOfMonth * 0.02, 0.85));
            usedMap[cat.id] = usedAmount;
        });
        state.categoryUsed = usedMap;
        saveState();
    }
}

function formatMoney(amount) {
    return amount.toLocaleString('zh-CN');
}

function showToast(message) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2000);
}

function updateBudgetSlider() {
    const slider = document.getElementById('budgetSlider');
    const display = document.getElementById('budgetAmount');
    
    slider.value = state.totalBudget;
    display.textContent = formatMoney(state.totalBudget);
    
    slider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value);
        state.totalBudget = val;
        display.textContent = formatMoney(val);
        recalcCategoryBudgets();
    });
}

function recalcCategoryBudgets() {
    if (!state.categoryBudgets || state.categoryBudgets.length === 0) return;
    
    const currentTotal = state.categoryBudgets.reduce((sum, b) => sum + b.amount, 0);
    if (currentTotal === 0) return;
    
    const ratio = state.totalBudget / currentTotal;
    state.categoryBudgets = state.categoryBudgets.map(b => ({
        ...b,
        amount: Math.round(b.amount * ratio)
    }));
}

function renderCategoryBudgetList() {
    const container = document.getElementById('categoryBudgetList');
    container.innerHTML = '';
    
    state.categoryBudgets.forEach(budget => {
        const cat = CATEGORIES.find(c => c.id === budget.id);
        if (!cat) return;
        
        const item = document.createElement('div');
        item.className = 'category-budget-item';
        item.innerHTML = `
            <div class="category-icon">${cat.icon}</div>
            <span class="category-name">${cat.name}</span>
            <div class="budget-input-wrap">
                <button data-action="decrease" data-id="${cat.id}">−</button>
                <input type="number" value="${budget.amount}" min="0" step="10" data-id="${cat.id}" />
                <button data-action="increase" data-id="${cat.id}">+</button>
            </div>
        `;
        container.appendChild(item);
    });
    
    container.querySelectorAll('.budget-input-wrap button').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const id = e.target.dataset.id;
            const action = e.target.dataset.action;
            const budget = state.categoryBudgets.find(b => b.id === id);
            if (!budget) return;
            
            if (action === 'decrease') {
                budget.amount = Math.max(0, budget.amount - 50);
            } else {
                budget.amount += 50;
            }
            
            renderCategoryBudgetList();
            renderDashboard();
        });
    });
    
    container.querySelectorAll('.budget-input-wrap input').forEach(input => {
        input.addEventListener('change', (e) => {
            const id = e.target.dataset.id;
            const val = parseInt(e.target.value) || 0;
            const budget = state.categoryBudgets.find(b => b.id === id);
            if (budget) {
                budget.amount = Math.max(0, val);
            }
            renderDashboard();
        });
    });
}

function aiGenerateBudgets() {
    const rules = {
        weekdayPattern: [0.02, 0.01, 0.03],
        weekendBoost: 1.2,
        eatingOutFreq: 0.8,
        transportMode: 'mixed',
        hobbiesIntensity: 0.6
    };
    
    const total = state.totalBudget;
    const aiBudgets = {};
    
    CATEGORIES.forEach(cat => {
        let ratio = cat.defaultRatio;
        ratio *= (0.85 + Math.random() * 0.3);
        aiBudgets[cat.id] = ratio;
    });
    
    const totalRatio = Object.values(aiBudgets).reduce((a, b) => a + b, 0);
    CATEGORIES.forEach(cat => {
        aiBudgets[cat.id] = Math.round((aiBudgets[cat.id] / totalRatio) * total);
    });
    
    let currentTotal = Object.values(aiBudgets).reduce((a, b) => a + b, 0);
    const diff = total - currentTotal;
    if (diff !== 0) {
        const biggestCat = CATEGORIES.reduce((prev, cur) => 
            aiBudgets[cur.id] > aiBudgets[prev.id] ? cur : prev
        );
        aiBudgets[biggestCat.id] += diff;
    }
    
    state.categoryBudgets = CATEGORIES.map(cat => ({
        id: cat.id,
        amount: aiBudgets[cat.id]
    }));
    
    renderCategoryBudgetList();
    showToast('已生成 AI 推荐方案');
}

function renderDashboard() {
    const totalBudget = state.totalBudget;
    const totalUsed = Object.values(state.categoryUsed).reduce((a, b) => a + b, 0);
    const totalRemain = Math.max(0, totalBudget - totalUsed);
    const percent = totalBudget > 0 ? Math.min(totalUsed / totalBudget, 1) : 0;
    
    document.getElementById('totalBudgetDisplay').textContent = '¥ ' + formatMoney(totalBudget);
    document.getElementById('totalUsedDisplay').textContent = '¥ ' + formatMoney(totalUsed);
    document.getElementById('totalRemainDisplay').textContent = '¥ ' + formatMoney(totalRemain);
    document.getElementById('progressPercent').textContent = Math.round(percent * 100) + '%';
    
    const ring = document.getElementById('progressRing');
    const circumference = 2 * Math.PI * 50;
    const offset = circumference * (1 - percent);
    const progressFg = document.getElementById('ringProgress');
    progressFg.style.strokeDasharray = circumference;
    progressFg.style.strokeDashoffset = offset;
    
    ring.classList.remove('warning', 'danger');
    if (percent >= 0.9) ring.classList.add('danger');
    else if (percent >= 0.7) ring.classList.add('warning');
    
    const list = document.getElementById('categoryList');
    list.innerHTML = '';
    
    CATEGORIES.forEach(cat => {
        const budget = state.categoryBudgets.find(b => b.id === cat.id);
        const used = state.categoryUsed[cat.id] || 0;
        const budgetAmount = budget ? budget.amount : 0;
        const catPercent = budgetAmount > 0 ? Math.min(used / budgetAmount, 1) : 0;
        
        let statusClass = '';
        if (catPercent >= 0.9) statusClass = 'danger';
        else if (catPercent >= 0.7) statusClass = 'warning';
        
        const item = document.createElement('div');
        item.className = 'category-item';
        item.innerHTML = `
            <div class="category-icon">${cat.icon}</div>
            <div class="category-info">
                <div class="category-header">
                    <span class="category-name">${cat.name}</span>
                    <span class="category-amount">¥${formatMoney(used)} / ¥${formatMoney(budgetAmount)}</span>
                </div>
                <div class="category-progress">
                    <div class="category-progress-fill ${statusClass}" style="width: ${catPercent * 100}%"></div>
                </div>
            </div>
        `;
        list.appendChild(item);
    });
}

function setupNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    const sections = document.querySelectorAll('.section');
    
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const target = item.dataset.target;
            
            navItems.forEach(n => n.classList.remove('active'));
            sections.forEach(s => s.classList.remove('active'));
            
            item.classList.add('active');
            document.getElementById(target).classList.add('active');
            
            if (target === 'budgetSection') {
                renderCategoryBudgetList();
            } else if (target === 'dashboardSection') {
                renderDashboard();
            }
        });
    });
}

function setupSaveButton() {
    document.getElementById('saveBudgetBtn').addEventListener('click', () => {
        const catTotal = state.categoryBudgets.reduce((sum, b) => sum + b.amount, 0);
        
        if (catTotal !== state.totalBudget) {
            if (!confirm(`分类合计 ¥${formatMoney(catTotal)} 与总预算 ¥${formatMoney(state.totalBudget)} 不一致，是否继续保存？`)) {
                return;
            }
        }
        
        saveState();
        showToast('预算已保存');
        
        setTimeout(() => {
            document.querySelector('.nav-item[data-target="dashboardSection"]').click();
        }, 800);
    });
}

let deferredPrompt = null;

function setupPWA() {
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').catch(err => {
                console.warn('SW registration failed:', err);
            });
        });
    }
    
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        document.getElementById('installBtn').style.display = 'flex';
    });
    
    window.addEventListener('appinstalled', () => {
        deferredPrompt = null;
        document.getElementById('installBtn').style.display = 'none';
        showToast('安装成功！');
    });
    
    document.getElementById('installBtn')?.addEventListener('click', async () => {
        if (deferredPrompt) {
            deferredPrompt.prompt();
            const { outcome } = await deferredPrompt.userChoice;
            console.log('Install outcome:', outcome);
            deferredPrompt = null;
            document.getElementById('installBtn').style.display = 'none';
        } else {
            document.getElementById('installModal').style.display = 'flex';
        }
    });
    
    document.getElementById('closeModalBtn')?.addEventListener('click', () => {
        document.getElementById('installModal').style.display = 'none';
    });
    
    document.querySelector('#installModal .modal-overlay')?.addEventListener('click', () => {
        document.getElementById('installModal').style.display = 'none';
    });
}

function init() {
    loadState();
    updateBudgetSlider();
    renderCategoryBudgetList();
    renderDashboard();
    setupNavigation();
    setupSaveButton();
    
    document.getElementById('aiGenerateBtn').addEventListener('click', aiGenerateBudgets);
    
    setupPWA();
}

document.addEventListener('DOMContentLoaded', init);
