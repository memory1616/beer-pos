const { describe, it, expect } = require('@jest/globals');
const {
  FallbackProvider,
  isFallbackEligible,
  DEFAULT_CHAIN,
} = require('../../src/services/notify/provider/FallbackProvider');
const {
  DELIVERY_STATUS,
  ERROR_CODES,
  makeResult,
  makeUnknownResult,
} = require('../../src/services/notify/provider/NotificationProvider');

/**
 * Tạo một provider giả với kết quả cố định.
 */
function stubProvider(name, result) {
  return {
    name,
    calls: 0,
    async sendMessage() {
      this.calls += 1;
      if (typeof result === 'function') return result(this.calls);
      return result;
    },
    async testConnection() {
      return { success: true, provider: name, message: 'ok' };
    },
    getProviderStatus() {
      return { provider: name, available: true };
    },
  };
}

describe('FallbackProvider — quy tắc fallback', () => {
  describe('isFallbackEligible', () => {
    it('không fallback khi thành công', () => {
      expect(isFallbackEligible({ success: true })).toBe(false);
    });

    it('không fallback khi trạng thái là unknown', () => {
      const result = makeUnknownResult({ errorCode: ERROR_CODES.TIMEOUT });
      expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
      expect(isFallbackEligible(result)).toBe(false);
    });

    it('fallback được khi lỗi tạm thời', () => {
      const result = makeResult({
        success: false,
        errorCode: ERROR_CODES.TEMPORARY_ERROR,
        errorMessage: 'provider 5xx',
        retryable: true,
      });
      expect(isFallbackEligible(result)).toBe(true);
    });

    it('KHONG fallback khi lỗi cấu hình (lỗi vĩnh viễn, cần sửa cấu hình)', () => {
      const result = makeResult({
        success: false,
        errorCode: ERROR_CODES.CONFIG_ERROR,
        errorMessage: 'chua cau hinh',
        retryable: false,
      });
      expect(isFallbackEligible(result)).toBe(false);
    });

    it('KHONG fallback khi lỗi vinh vien (nhom khong hop le)', () => {
      const result = makeResult({
        success: false,
        errorCode: ERROR_CODES.INVALID_GROUP,
        errorMessage: 'thieu group id',
        retryable: false,
      });
      expect(isFallbackEligible(result)).toBe(false);
    });

    it('KHONG fallback khi loi quyen', () => {
      const result = makeResult({
        success: false,
        errorCode: ERROR_CODES.PERMISSION_DENIED,
        errorMessage: '401',
        retryable: false,
      });
      expect(isFallbackEligible(result)).toBe(false);
    });

    it('KHONG fallback khi loi noi dung', () => {
      const result = makeResult({
        success: false,
        errorCode: ERROR_CODES.INVALID_CONTENT,
        errorMessage: 'sai payload',
        retryable: false,
      });
      expect(isFallbackEligible(result)).toBe(false);
    });
  });

  describe('sendMessage — chuoi provider', () => {
    it('provider dau tien thanh cong → khong goi provider sau', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeResult({
          success: true,
          providerMessageId: 'bzh_1',
          deliveryStatus: DELIVERY_STATUS.ACCEPTED,
        })
      );
      const backup = stubProvider('omicall', makeResult({ success: true, providerMessageId: 'om_1' }));

      const provider = new FallbackProvider({
        name: 'fallback',
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'xin chao' });

      expect(result.success).toBe(true);
      expect(result.providerMessageId).toBe('bzh_1');
      expect(result.raw.providerUsed).toBe('beer_zalo_hub');
      expect(result.raw.fallbackUsed).toBe(false);
      expect(primary.calls).toBe(1);
      expect(backup.calls).toBe(0);
    });

    it('provider dau tinh loi tam thoi → fallback sang provider thu hai', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.TEMPORARY_ERROR,
          errorMessage: 'hub down',
          retryable: true,
        })
      );
      const backup = stubProvider(
        'omicall',
        makeResult({
          success: true,
          providerMessageId: 'om_1',
          deliveryStatus: DELIVERY_STATUS.ACCEPTED,
        })
      );

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'xin chao' });

      expect(result.success).toBe(true);
      expect(result.raw.providerUsed).toBe('omicall');
      expect(result.raw.fallbackUsed).toBe(true);
      expect(result.raw.fallbackChain).toEqual(['beer_zalo_hub', 'omicall']);
      expect(primary.calls).toBe(1);
      expect(backup.calls).toBe(1);
    });

    it('loi vinh vien → KHONG fallback', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.INVALID_CONTENT,
          errorMessage: 'sai payload',
          retryable: false,
        })
      );
      const backup = stubProvider('omicall', makeResult({ success: true, providerMessageId: 'om_1' }));

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'xin chao' });

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ERROR_CODES.INVALID_CONTENT);
      expect(result.raw.fallbackBlocked).toBe(true);
      expect(backup.calls).toBe(0);
    });

    it('trang thai unknown → KHONG fallback (tranh gui trung)', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeUnknownResult({ errorCode: ERROR_CODES.TIMEOUT, errorMessage: 'timeout' })
      );
      const backup = stubProvider('omicall', makeResult({ success: true, providerMessageId: 'om_1' }));

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'xin chao' });

      expect(result.success).toBe(false);
      expect(result.deliveryStatus).toBe(DELIVERY_STATUS.UNKNOWN);
      expect(backup.calls).toBe(0);
    });

    it('provider nem exception → tiep tuc chuoi', async () => {
      const primary = {
        name: 'beer_zalo_hub',
        calls: 0,
        async sendMessage() {
          this.calls += 1;
          throw new Error('adapter bug');
        },
        getProviderStatus() {
          return { provider: 'beer_zalo_hub', available: true };
        },
      };
      const backup = stubProvider(
        'omicall',
        makeResult({
          success: true,
          providerMessageId: 'om_1',
          deliveryStatus: DELIVERY_STATUS.ACCEPTED,
        })
      );

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'x' });

      expect(result.success).toBe(true);
      expect(result.raw.providerUsed).toBe('omicall');
      expect(backup.calls).toBe(1);
    });

    it('het chuoi → tra ve ket qua cuoi cung', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.TEMPORARY_ERROR,
          errorMessage: 'hub down',
          retryable: true,
        })
      );
      const backup = stubProvider(
        'omicall',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.TEMPORARY_ERROR,
          errorMessage: 'om down',
          retryable: true,
        })
      );

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const result = await provider.sendMessage({ groupId: 'g1', text: 'x' });

      expect(result.success).toBe(false);
      expect(result.raw.providerUsed).toBe('omicall');
      expect(result.raw.fallbackUsed).toBe(true);
    });

    it('chuoi rong → loi cau hinh', async () => {
      const provider = new FallbackProvider({ chain: [] });
      const result = await provider.sendMessage({});
      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ERROR_CODES.CONFIG_ERROR);
    });

    it('MOI provider chi duoc thu MOT LAN', async () => {
      const primary = stubProvider(
        'beer_zalo_hub',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.TEMPORARY_ERROR,
          errorMessage: 'hub down',
          retryable: true,
        })
      );
      const backup = stubProvider(
        'omicall',
        makeResult({
          success: false,
          errorCode: ERROR_CODES.TEMPORARY_ERROR,
          errorMessage: 'om down',
          retryable: true,
        })
      );

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      await provider.sendMessage({ groupId: 'g1', text: 'x' });

      expect(primary.calls).toBe(1);
      expect(backup.calls).toBe(1);
    });
  });

  describe('testConnection', () => {
    it('bao cao tung thanh vien trong chuoi', async () => {
      const primary = stubProvider('beer_zalo_hub', makeResult({ success: true }));
      const backup = stubProvider('omicall', makeResult({ success: true }));

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const res = await provider.testConnection();
      expect(res.success).toBe(true);
      expect(res.chain).toHaveLength(2);
      expect(res.chain[0].provider).toBe('beer_zalo_hub');
      expect(res.chain[1].provider).toBe('omicall');
    });
  });

  describe('getProviderStatus', () => {
    it('tra ve trang thai chuoi', () => {
      const primary = stubProvider('beer_zalo_hub', makeResult({ success: true }));
      const backup = stubProvider('omicall', makeResult({ success: true }));

      const provider = new FallbackProvider({
        chain: [
          { name: 'beer_zalo_hub', instance: primary },
          { name: 'omicall', instance: backup },
        ],
      });

      const status = provider.getProviderStatus();
      expect(status.chain).toHaveLength(2);
      expect(status.features.fallback).toBe(true);
    });
  });

  describe('chuoi mac dinh', () => {
    it('la beer_zalo_hub → omicall', () => {
      expect(DEFAULT_CHAIN).toEqual(['beer_zalo_hub', 'omicall']);
    });
  });
});
