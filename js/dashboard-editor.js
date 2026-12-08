/**
 * Mobile Dashboard Editor - SortableJS Integration
 * Handles the "Edit Mode" and saving/loading of the dashboard card layout.
 */

document.addEventListener('DOMContentLoaded', () => {
    const editBtn = document.getElementById('mobileEditDashboardBtn');
    const dashboardGrid = document.getElementById('dashboardGrid');
    
    if (!editBtn || !dashboardGrid) return;

    let sortableInstance = null;
    let isEditing = false;

    let isExpanded = false;

    // 1. Initialize: Add drag handles to all cards
    const cards = Array.from(dashboardGrid.querySelectorAll('.dashboard-card'));
    cards.forEach(card => {
        const handle = document.createElement('div');
        handle.className = 'card-drag-handle';
        handle.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="9" x2="20" y2="9"></line><line x1="4" y1="15" x2="20" y2="15"></line></svg>`;
        card.appendChild(handle);
    });

    // 2. Load and Apply Saved Order
    function applyOrderToDOM(orderArray) {
        orderArray.forEach((cardId, index) => {
            const card = dashboardGrid.querySelector(`[data-card-id="${cardId}"]`);
            if (card) {
                // We use setProperty with !important to override the CSS media query rules
                card.style.setProperty('order', index + 1, 'important');
            }
        });
    }

    const savedOrder = localStorage.getItem('dearskin_dashboard_order');
    if (savedOrder) {
        try {
            const orderArray = JSON.parse(savedOrder);
            applyOrderToDOM(orderArray);
        } catch (e) {
            console.error('Failed to parse saved dashboard order:', e);
        }
    }

    // 3. Toggle Edit Mode (3-Step Flow: Expand -> Edit -> Done/Collapse)
    editBtn.addEventListener('click', (event) => {
        if (event) event.stopPropagation();
        if (!isExpanded && !isEditing) {
            // Step 1: Expand button to show text
            isExpanded = true;
            editBtn.classList.add('expanded');
        } else if (isExpanded && !isEditing) {
            // Step 2: Enter Edit Mode
            isEditing = true;
            dashboardGrid.classList.add('edit-mode');
            editBtn.classList.add('active');
            editBtn.innerHTML = `
                <svg class="edit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                <span class="edit-text">Done</span>
            `;

            // If a saved order exists, SortableJS needs the DOM elements to physically be in that order
            // because Sortable works on DOM position, not CSS 'order'.
            if (localStorage.getItem('dearskin_dashboard_order')) {
                 const orderArray = JSON.parse(localStorage.getItem('dearskin_dashboard_order'));
                 orderArray.forEach(id => {
                     const card = dashboardGrid.querySelector(`[data-card-id="${id}"]`);
                     if (card) dashboardGrid.appendChild(card);
                 });
            }

            if (typeof Sortable === 'undefined') {
                console.warn('⚠️ SortableJS is not loaded globally.');
                return;
            }

            if (!sortableInstance) {
                sortableInstance = new Sortable(dashboardGrid, {
                    animation: 250,
                    handle: '.card-drag-handle', // Drag handle selector
                    ghostClass: 'sortable-ghost',
                    easing: "cubic-bezier(0.4, 0.0, 0.2, 1)",
                    forceFallback: true, // Better touch support
                    fallbackClass: 'sortable-fallback',
                    onEnd: function () {
                        // We must reapply explicit CSS orders when drag ends 
                        // so that our !important inline styles are updated correctly
                        const newCards = Array.from(dashboardGrid.querySelectorAll('.dashboard-card'));
                        const newOrderIds = newCards.map(c => c.getAttribute('data-card-id')).filter(id => id);
                        applyOrderToDOM(newOrderIds);
                    }
                });
            } else {
                sortableInstance.option('disabled', false);
            }
        } else if (isEditing) {
            // Step 3: Exit Edit Mode and Collapse Button
            isEditing = false;
            isExpanded = false;
            
            dashboardGrid.classList.remove('edit-mode');
            editBtn.classList.remove('active');
            editBtn.classList.remove('expanded');
            editBtn.innerHTML = `
                <svg class="edit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                <span class="edit-text">Edit Layout</span>
            `;
            
            if (sortableInstance) {
                sortableInstance.option('disabled', true);
                saveDashboardOrder();
            }
        }
    });

    // 4. Save Function
    function saveDashboardOrder() {
        const currentCards = Array.from(dashboardGrid.querySelectorAll('.dashboard-card'));
        const orderArray = currentCards.map(card => card.getAttribute('data-card-id')).filter(id => id);
        localStorage.setItem('dearskin_dashboard_order', JSON.stringify(orderArray));
        applyOrderToDOM(orderArray); // Enforce visually
        console.log('Dashboard layout saved:', orderArray);
    }

    // 5. Collapse Edit Button / Exit Edit Mode on Click Outside
    document.addEventListener('click', (event) => {
        const isClickInsideBtn = editBtn.contains(event.target);
        const isClickInsideGrid = dashboardGrid.contains(event.target);
        
        if (!isClickInsideBtn && !isClickInsideGrid) {
            if (isEditing) {
                isEditing = false;
                isExpanded = false;
                
                dashboardGrid.classList.remove('edit-mode');
                editBtn.classList.remove('active');
                editBtn.classList.remove('expanded');
                editBtn.innerHTML = `
                    <svg class="edit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                    <span class="edit-text">Edit Layout</span>
                `;
                
                if (sortableInstance) {
                    sortableInstance.option('disabled', true);
                    saveDashboardOrder();
                }
            } else if (isExpanded) {
                isExpanded = false;
                editBtn.classList.remove('expanded');
            }
        }
    });
});
