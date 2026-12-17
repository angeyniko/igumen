// store/classes/manageSetpoints.js

import { nowMoscow } from '@/utils/timeUtils';
export default class ManageSetpoints {
    constructor(dID, config) {
        if (!dID || !config) {
            throw new Error('[ManageSetpoints] Инициализация - dID или config не определены');
        }
        this.settingsData = {
            name: dID,
            type: '',
            request: '',
            payload: {
                config: config,
                room: null,
                clearKey: null,
                param: null,
                setKey: null,
                device: null,
                value: null,
                value_name: null,
                value_type: null,
                id: null,
                updated: nowMoscow()
            },
            limits: {
              limHigh: 36,
              limLow: 8,
              limStep: 1,
              updated: nowMoscow()
            }
        };
    }
}
