'use strict';
/** Workflow documents served through MCP resources, prompts and melvor_guide. */
const fs = require('node:fs');
const path = require('node:path');

const GUIDE_DIR = path.join(__dirname, '..', '..', 'references', 'mcp');
const TOPICS = {
  overview: {
    title: 'Melvor MCP 总览',
    file: 'overview.md',
    description: '工具定位、脚本值守概念、目标与安全边界',
  },
  goals: {
    title: '目标与保底链',
    file: 'goals.md',
    description: '设置/修改/清空目标的流程、三要素与保底链格式',
  },
  report: {
    title: '定时汇报、值守恢复与自修复',
    file: 'report.md',
    description: '五字段汇报、异常停止值守的授权恢复、异常处理与本地修复 Commit 流程',
  },
  troubleshoot: {
    title: '排障与预演',
    file: 'troubleshoot.md',
    description: '排查“为什么没动”、预演下一步，以及环境问题与系统缺陷的区分',
  },
};

function topics() {
  return Object.entries(TOPICS).map(([id, meta]) => ({
    id,
    title: meta.title,
    description: meta.description,
  }));
}

function getGuide(topic = 'overview') {
  const id = String(topic || 'overview');
  const meta = TOPICS[id];
  if (!meta) throw new Error(`未知 guide 主题：${topic}`);
  const file = path.join(GUIDE_DIR, meta.file);
  return {
    topic: id,
    title: meta.title,
    text: fs.readFileSync(file, 'utf8'),
    uri: `melvor://guide/${id}`,
  };
}

module.exports = { GUIDE_DIR, TOPICS, topics, getGuide };
