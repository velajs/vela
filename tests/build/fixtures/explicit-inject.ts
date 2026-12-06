// Decorator syntax with an explicit @Inject on every constructor parameter.
// Bundled by Wrangler's esbuild, which emits no design:paramtypes metadata.
import { Controller, Get, Inject, Injectable, InjectionToken, Module, Param } from '@velajs/vela';
import { serve } from './serve';

const GREETING = new InjectionToken<string>('greeting');

@Injectable()
class Greeter {
  constructor(@Inject(GREETING) private readonly word: string) {}
  greet(name: string): string {
    return `${this.word}, ${name}`;
  }
}

@Controller('/hello')
class HelloController {
  constructor(@Inject(Greeter) private readonly greeter: Greeter) {}
  @Get('/:name')
  hello(@Param('name') name: string) {
    return { message: this.greeter.greet(name) };
  }
}

@Module({
  controllers: [HelloController],
  providers: [Greeter, { provide: GREETING, useValue: 'Hello' }],
})
class AppModule {}

export default serve(AppModule);
