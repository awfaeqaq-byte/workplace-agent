// These fixtures are available only as editable drafts. They never grant
// access to a production line or register a duty by themselves.
export const productionSample = {
  goal:'持续保障产线效率，控制设备的使用与更新成本。',
  notes:[
    '日期,设备,良品率,停机分钟,新机报价(元),旧机残值(元),安装调试费(元),切换停机损失(元),月停机损失(元),月维护费(元),新机月停机损失(元),新机月维护费(元)',
    ...['99.1%,8,118000','99.3%,7,118000','98.9%,9,118000','99.0%,8,118000','97.0%,16,98000','93.0%,38,89000']
      .map((row,i)=>'2026-12-0'+(i+1)+',A01,'+row+',20000,5000,2000,7500,2100,1200,600')
  ].join('\n')
}
