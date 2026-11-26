export const taskGroups = {
  main: { title: '主实验', types: ['experiment'], icon: 'experiment' },
  validation: { title: '外部验证', types: ['validation'], icon: 'validation' },
  other: { title: '其它', types: ['migration', 'analysis', 'other'], icon: 'analysis' },
};

export const taskGroup = type => Object.keys(taskGroups).find(key => taskGroups[key].types.includes(type)) || 'other';
export const isTaskGroup = key => Object.hasOwn(taskGroups, key);
