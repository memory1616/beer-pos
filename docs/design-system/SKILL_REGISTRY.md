# Skill registry

Đánh giá ngày 2026-12-16. Chỉ cài skill có repo chính chủ, không đụng stack.

| Skill | Nguồn | Cài? | Lý do |
|---|---|---|---|
| frontend-design | [anthropics/skills](https://github.com/anthropics/skills) | Không cài vào repo | Hướng dẫn thẩm mỹ chung, dễ đẩy agent ra khỏi token sẵn có (Be Vietnam Pro, navy/vàng, HTML thuần). Đọc khi làm trang marketing mới, không dùng để đè POS. |
| web-design-guidelines | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | Không cài vào repo | Hữu ích để rà accessibility. Bản skill kéo guideline theo commit pin. Chưa cài vì project đã có rule `.cursor/rules/visual-quality.mdc` và test tương phản. Cài sau nếu muốn audit `file:line` tự động. |
| react-best-practices | vercel-labs/agent-skills | Không | App không dùng React. Cài sẽ khiến agent viết lại UI. |
| ui-ux-pro-max, impeccable | Không xác minh được repo chính chủ trong phiên này | Không | Không chạy script cài từ nguồn chưa đọc SKILL.md. |

Skill đã có trên máy, không ghi đè: `using-superpowers`, `find-skills`.

Cách cài sau, ở thư mục project, sau khi đọc SKILL.md:

```bash
npx skills add https://github.com/vercel-labs/agent-skills --skill web-design-guidelines
```

Không dùng `-g` nếu muốn skill chỉ thuộc project.
