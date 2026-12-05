import { describe, it, expect } from 'vitest';
import { missingFields, parsePastedContainers, STATUS_LABEL, REQUEST_LABEL, requestLabel } from '../../public/js/lib/jobs.js';

const full = {
  kind: 'TR', customer: 'KOLA SHIPPING', service_type: 'Import Cons', description: 'Used car', bl_no: 'OOLU2300001100',
  effective_date: '2026-12-01', origin: 'LCH', destination: 'MSFZ', container_no: 'ABCU1000011',
};

describe('missingFields', () => {
  it('complete TR job has nothing missing', () => {
    expect(missingFields(full)).toEqual([]);
  });

  it('SV job does not need a container number', () => {
    expect(missingFields({ ...full, kind: 'SV', container_no: '' })).toEqual([]);
  });

  it('lists Thai labels of empty required fields', () => {
    expect(missingFields({ ...full, description: '', container_no: '  ' })).toEqual(['Description', 'เลขตู้']);
  });
});

describe('parsePastedContainers', () => {
  it('reads one container per line with optional weight', () => {
    expect(parsePastedContainers('ABCU1000048  27,040\n\nABCU1000053\t27040\nWHSU3000018')).toEqual([
      { container_no: 'ABCU1000048', cargo_weight_kg: 27040 },
      { container_no: 'ABCU1000053', cargo_weight_kg: 27040 },
      { container_no: 'WHSU3000018', cargo_weight_kg: null },
    ]);
  });
});

describe('labels', () => {
  it('has Thai status labels', () => {
    expect(STATUS_LABEL.wait_info).toBe('รอข้อมูล');
    expect(REQUEST_LABEL.requested).toBe('รอบัญชีตรวจ');
    expect(requestLabel({ status: 'merged', merged_into_no: 'BL202611300003' })).toBe('ถูกรวมเข้า BL202611300003');
  });
});
