using System;
using System.Collections.Generic;

namespace BlackThunder.BlackPy
{
    public class SceneFrameRequest
    {
        public string RunId { get; set; } = "";
        public SceneState Scene { get; set; } = null!;
    }

    public class SceneState
    {
        public bool Active { get; set; }
        public string Background { get; set; } = "plain";
        public string? BackgroundImage { get; set; }
        public SpriteState[] Sprites { get; set; } = Array.Empty<SpriteState>();
        public SpriteState[] Stamps { get; set; } = Array.Empty<SpriteState>();
        public DisplayState[] Displays { get; set; } = Array.Empty<DisplayState>();
        public string Message { get; set; } = "";
        public TextInputPrompt? TextInput { get; set; }
    }

    public class DisplayState : DisplayDefinition
    {
        public string Text { get; set; } = "—";
    }

    public class TextInputPrompt
    {
        public int Id { get; set; }
        public string Message { get; set; } = "";
        public string Actor { get; set; } = "";
    }

    public class SpriteState
    {
        public string Id { get; set; } = "";
        public string Kind { get; set; } = "cat";
        public string? Image { get; set; }
        public double X { get; set; }
        public double Y { get; set; }
        public double Width { get; set; } = 70;
        public double Height { get; set; } = 70;
        public double Heading { get; set; }
        public double DrawingHeadingOffset { get; set; }
        public string Color { get; set; } = "#ffb347";
        public string Tint { get; set; } = "#FFFFFF";
        public double Opacity { get; set; } = 1;
        public double Hue { get; set; }
        public bool Visible { get; set; } = true;
        public bool Active { get; set; } = true;
        public bool FlipHorizontal { get; set; }
        public bool FlipVertical { get; set; }
        public string Label { get; set; } = "";
        public string Speech { get; set; } = "";
    }

    /// <summary>Owns the latest Python animation frame on the runtime's single simulation thread.</summary>
    public class SceneController
    {
        // Front
        public SceneState State { get; private set; } = new();

        // Internal
        private static readonly HashSet<string> _backgrounds = new(StringComparer.Ordinal)
        {
            "plain", "city", "dance", "track", "court", "forest",
        };
        private static readonly HashSet<string> _kinds = new(StringComparer.Ordinal)
        {
            "cat", "car", "rabbit", "ball", "bat", "ghost", "star", "basket", "paddle", "rocket", "flag", "planet",
        };
        private string? _runId;


        // Content --------------------
        // Run lifetime
        public static bool IsBackgroundKind(string kind) => kind != null && _backgrounds.Contains(kind);
        public static bool IsActorKind(string kind) => kind != null && _kinds.Contains(kind);

        public void BeginRun(string runId)
        {
            _runId = runId;
            State = new SceneState();
        }

        public void Submit(SceneFrameRequest request)
        {
            if (_runId == null || request.RunId != _runId)
                throw new BlackPyException(409, "끝났거나 다른 실행의 장면입니다.");

            State = CopyValidated(request.Scene);
        }

        public void ClearTextInput()
        {
            if (State.TextInput == null) return;

            State = new SceneState
            {
                Active = State.Active,
                Background = State.Background,
                BackgroundImage = State.BackgroundImage,
                Sprites = State.Sprites,
                Stamps = State.Stamps,
                Displays = State.Displays,
                Message = State.Message,
            };
        }

        public void EndRun()
        {
            _runId = null;
            ClearTextInput();
        }

        /// <summary>Drops the last frame so the stage shows where the characters start.</summary>
        public void Clear() => State = new SceneState();

        public void SetDisplays(DisplayDefinition[] definitions)
        {
            var displays = new DisplayState[definitions.Length];
            for (int i = 0; i < definitions.Length; i++)
            {
                var definition = definitions[i];
                var previous = Array.Find(State.Displays, display => display.Name == definition.Name
                    && display.Variable == definition.Variable);
                displays[i] = new DisplayState
                {
                    Name = definition.Name, Variable = definition.Variable,
                    X = definition.X, Y = definition.Y, Scale = definition.Scale,
                    Text = previous?.Text ?? "—",
                };
            }

            State = new SceneState
            {
                Active = State.Active, Background = State.Background, Sprites = State.Sprites,
                BackgroundImage = State.BackgroundImage, Stamps = State.Stamps,
                Message = State.Message, TextInput = State.TextInput, Displays = displays,
            };
        }

        // Frame validation
        internal static SceneState CopyValidated(SceneState scene)
        {
            if (scene == null || scene.Background == null || !_backgrounds.Contains(scene.Background))
                throw Invalid("준비된 배경 이름을 사용해 주세요.");
            if (scene.Message == null || scene.Message.Length > 200)
                throw Invalid("장면 안내는 200자까지 사용할 수 있습니다.");
            if (scene.Sprites == null || scene.Sprites.Length > StageLimits.MaximumActors)
                throw Invalid($"한 장면에는 캐릭터를 {StageLimits.MaximumActors}개까지 놓을 수 있습니다.");
            if (scene.Stamps == null || scene.Stamps.Length > 2048)
                throw Invalid("한 장면에는 도장을 2048개까지 찍을 수 있습니다.");
            if (!ValidImage(scene.BackgroundImage)) throw Invalid("배경 이미지 이름을 확인해 주세요.");
            if (scene.Displays == null || scene.Displays.Length > 64)
                throw Invalid("한 장면에는 디스플레이를 64개까지 놓을 수 있습니다.");

            var displays = new DisplayState[scene.Displays.Length];
            var displayNames = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 0; i < displays.Length; i++)
            {
                var display = scene.Displays[i];
                ProjectLoader.ValidateDisplay(display);
                if (!displayNames.Add(display.Name) || !ValidDisplayText(display.Text))
                    throw Invalid("디스플레이 이름은 서로 달라야 하며 표시 값은 200자까지 사용할 수 있습니다.");
                displays[i] = new DisplayState
                {
                    Name = display.Name, Variable = display.Variable, Text = display.Text,
                    X = display.X, Y = display.Y, Scale = display.Scale,
                };
            }

            var prompt = scene.TextInput;
            if (prompt != null && (prompt.Id <= 0 || prompt.Message == null || prompt.Message.Length > 2000
                || prompt.Actor == null || prompt.Actor.Length > 80))
                throw Invalid("입력 질문은 올바른 번호와 2000자 이하의 안내, 80자 이하의 대상 이름이 필요합니다.");

            return new SceneState
            {
                Active = true,
                Background = scene.Background,
                BackgroundImage = scene.BackgroundImage,
                Sprites = CopySprites(scene.Sprites),
                Stamps = CopySprites(scene.Stamps),
                Displays = displays,
                Message = scene.Message,
                TextInput = prompt == null ? null : new TextInputPrompt
                {
                    Id = prompt.Id,
                    Message = prompt.Message,
                    Actor = prompt.Actor,
                },
            };
        }

        private static SpriteState[] CopySprites(SpriteState[] source)
        {
            var sprites = new SpriteState[source.Length];
            var ids = new HashSet<string>(StringComparer.Ordinal);

            for (int i = 0; i < sprites.Length; i++)
            {
                var sprite = source[i];
                if (sprite == null || string.IsNullOrWhiteSpace(sprite.Id) || sprite.Id.Length > 64)
                    throw Invalid("캐릭터 이름은 1자부터 64자까지 필요합니다.");
                if (!ids.Add(sprite.Id)) throw Invalid("장면 안의 캐릭터 식별자는 서로 달라야 합니다.");
                if (sprite.Kind == null || !_kinds.Contains(sprite.Kind))
                    throw Invalid("준비된 캐릭터 모양을 사용해 주세요.");
                if (!ValidImage(sprite.Image)) throw Invalid("캐릭터 이미지 이름을 확인해 주세요.");
                if (sprite.Label == null || sprite.Label.Length > 80)
                    throw Invalid("캐릭터 설명은 80자까지 사용할 수 있습니다.");
                if (sprite.Speech == null || sprite.Speech.Length > 200)
                    throw Invalid("말풍선은 200자까지 사용할 수 있습니다.");
                if (!ValidColor(sprite.Color)) throw Invalid("색은 #으로 시작하는 여섯 자리 색상 코드로 적어 주세요.");
                if (!ValidColor(sprite.Tint)) throw Invalid("색은 #으로 시작하는 여섯 자리 색상 코드로 적어 주세요.");
                ValidateNumber(sprite.Opacity, 0, 1, "불투명도");
                ValidateNumber(sprite.Hue, 0, 360, "색조");

                ValidateNumber(sprite.X, -100000, 100000, "가로 위치");
                ValidateNumber(sprite.Y, -100000, 100000, "세로 위치");
                ValidateNumber(sprite.Width, 1, 2000, "가로 크기");
                ValidateNumber(sprite.Height, 1, 2000, "세로 크기");
                ValidateNumber(sprite.Heading, -1000000, 1000000, "회전 각도");
                ValidateNumber(sprite.DrawingHeadingOffset, -1000000, 1000000, "그림 회전 각도");
                sprites[i] = new SpriteState
                {
                    Id = sprite.Id,
                    Kind = sprite.Kind,
                    Image = sprite.Image,
                    X = sprite.X,
                    Y = sprite.Y,
                    Width = sprite.Width,
                    Height = sprite.Height,
                    Heading = sprite.Heading,
                    DrawingHeadingOffset = sprite.DrawingHeadingOffset,
                    Color = sprite.Color,
                    Tint = sprite.Tint, Opacity = sprite.Opacity, Hue = sprite.Hue,
                    Visible = sprite.Active && sprite.Visible,
                    Active = sprite.Active,
                    FlipHorizontal = sprite.FlipHorizontal,
                    FlipVertical = sprite.FlipVertical,
                    Label = sprite.Label,
                    Speech = sprite.Speech,
                };
            }

            return sprites;
        }

        private static bool ValidImage(string? image) => image == null || ProjectLoader.IsImageName(image);

        private static bool ValidDisplayText(string text)
        {
            if (text == null) return false;
            var length = 0;
            foreach (var rune in text.EnumerateRunes())
                if (++length > 200) return false;
            return true;
        }

        private static bool ValidColor(string color)
        {
            if (color == null || color.Length != 7 || color[0] != '#') return false;

            for (int i = 1; i < color.Length; i++)
            {
                var digit = color[i];
                if (!(digit >= '0' && digit <= '9' || digit >= 'a' && digit <= 'f'
                    || digit >= 'A' && digit <= 'F')) return false;
            }

            return true;
        }

        private static void ValidateNumber(double value, double minimum, double maximum, string label)
        {
            if (!double.IsFinite(value) || value < minimum || value > maximum)
                throw Invalid(label + "에 사용할 수 있는 범위의 숫자를 넣어 주세요.");
        }

        private static BlackPyException Invalid(string message) => new(400, message);
    }
}
