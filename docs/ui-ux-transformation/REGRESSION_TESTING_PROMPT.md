# REGRESSION TESTING PROMPT

## Mục tiêu

Mọi đổi UI phải chứng minh không làm hỏng nghiệp vụ, đặc biệt POS, công nợ, tồn kho, vỏ, sync, auth driver.

## Phạm vi test bắt buộc

- Token/contrast: `tests/design_system.test.js`, `tests/theme_contrast.test.js`, `tests/glass_system.test.js`.
- Rollout: `tests/glass_rollout.test.js`.
- Màn hình liên quan: chạy test theo prompt chuyên biệt.
- Visual: `tests/visual/glass.visual.js`, `tests/visual/app.visual.js` khi chạm nhiều màn.
- Lint: `npm run lint:ui`.

## Quy trình

1. Viết test mới trước, chạy RED.
2. Sửa CSS/markup tối thiểu, chạy GREEN.
3. Chạy suite nhóm bị ảnh hưởng.
4. Chạy 390/1440 + sáng/tối trên browser local với dữ liệu seed.
5. `git diff --check`; đọc diff để đảm bảo không chạm logic.

## Cấm

Không xoá test, không đổi expectation để che lỗi, không dùng dữ liệu khách thật, không deploy.

## Nghiệm thu & hoàn thành

Có output lệnh và số test; ảnh audit có fake data; checkpoint git tách riêng. Tham chiếu master/testing strategy.
