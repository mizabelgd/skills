import React from 'react';
import { createRoot } from 'react-dom/client';
import { listOrders } from './api';

createRoot(document.getElementById('root')).render(<button onClick={listOrders}>Orders</button>);
