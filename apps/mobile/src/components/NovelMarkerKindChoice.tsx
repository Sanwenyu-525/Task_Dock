import { Pressable, StyleSheet, Text, View } from "react-native";
import type { NovelAnnotationKind } from "../lib/novelAnnotations";
import { useTheme } from "../theme/ThemeProvider";
import { novelMarkerTone } from "../theme/novelMarkerTone";
import { font, radius, space } from "../theme/tokens";

/** Only an explicitly chosen historical classification may be persisted. */
export function NovelMarkerKindChoice({value,disabled,onChange}: {
  value?: NovelAnnotationKind; disabled?: boolean; onChange: (value: NovelAnnotationKind | undefined) => void;
}) {
  const { tokens } = useTheme();
  const options = [{ value: undefined, label: "保留历史类型" }, {value:"excerpt",label:"确认摘录"}, {value:"annotation",label:"确认批注"}] as const;
  return <View accessibilityRole="radiogroup" accessibilityLabel="确认历史记录类型" style={styles.row}>
    {options.map(option=>{
      const selected=value===option.value;
      const tone=novelMarkerTone(tokens, option.value ?? "unknown");
      return <Pressable key={option.label} accessibilityRole="radio" accessibilityLabel={option.label}
        accessibilityState={{checked:selected,disabled}} disabled={disabled} onPress={()=>{if(!disabled)onChange(option.value);}}
        style={[styles.option,{borderColor:selected?tone.ink:tokens.cardBorderStrong,backgroundColor:selected?tone.fill:tokens.card,opacity:disabled?0.6:1}]}>
        <Text style={[styles.label,{color:selected?tone.ink:tokens.textSoft}]}>{option.label}</Text>
      </Pressable>;
    })}
  </View>;
}
const styles=StyleSheet.create({
  row:{flexDirection:"row",flexWrap:"wrap",gap:space.xs,marginBottom:space.sm},
  option:{flexGrow:1,minHeight:44,paddingHorizontal:10,borderRadius:radius.control,borderWidth:StyleSheet.hairlineWidth,alignItems:"center",justifyContent:"center"},
  label:{fontSize:font.label,fontWeight:"600"},
});
